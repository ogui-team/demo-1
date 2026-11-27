// @vitest-environment happy-dom
// Milestone 14 — cooking dependency crawl + manifest.

import { describe, expect, it } from 'vitest';
import { buildManifest, dependencyCrawl, type CookEntry } from '@engine/1-kernel/core/public-api';

const entries: CookEntry[] = [
  { uri: 'scene', dependencies: ['mesh', 'tex'], bytes: 100 },
  { uri: 'mesh', dependencies: ['tex'], bytes: 200 },
  { uri: 'tex', dependencies: [], bytes: 50 },
  { uri: 'unused', dependencies: [], bytes: 999 },
];

describe('Cooking', () => {
  it('crawls only reachable assets from the include roots', () => {
    const reached = dependencyCrawl(entries, ['scene']);
    expect([...reached].sort()).toEqual(['mesh', 'scene', 'tex']);
  });

  it('builds a manifest with the reachable assets and total bytes', () => {
    const reached = dependencyCrawl(entries, ['scene']);
    const manifest = buildManifest(entries, reached);
    expect(manifest.assets.sort()).toEqual(['mesh', 'scene', 'tex']);
    expect(manifest.totalBytes).toBe(350);
  });
});