// File: client/src/1-kernel/core/build/Cooking.ts
//
// Milestone 14 — cooking dependency crawl + manifest. Given a flat asset table
// and a set of include roots, walk the dependency graph and emit only the
// reachable assets with their total byte cost.

export interface CookEntry {
  uri: string;
  dependencies: string[];
  bytes: number;
}

export interface CookManifest {
  assets: string[];
  totalBytes: number;
}

/**
 * Crawl the dependency graph from `roots` and return every reachable uri.
 * Roots are always included, even when they name no entry in the table.
 */
export function dependencyCrawl(entries: CookEntry[], roots: string[]): Set<string> {
  const byUri = new Map<string, CookEntry>();
  for (const entry of entries) byUri.set(entry.uri, entry);

  const reached = new Set<string>();
  const queue: string[] = [];
  for (const root of roots) {
    if (reached.has(root)) continue;
    reached.add(root);
    queue.push(root);
  }

  for (let i = 0; i < queue.length; i++) {
    const entry = byUri.get(queue[i]);
    if (!entry) continue;
    for (const dep of entry.dependencies) {
      if (reached.has(dep)) continue;
      reached.add(dep);
      queue.push(dep);
    }
  }

  return reached;
}

/**
 * Build the cook manifest for the reachable set: the sorted asset list and the
 * summed byte cost. Unreachable entries are not shipped.
 */
export function buildManifest(entries: CookEntry[], reached: Set<string>): CookManifest {
  const assets: string[] = [];
  let totalBytes = 0;
  for (const entry of entries) {
    if (!reached.has(entry.uri)) continue;
    assets.push(entry.uri);
    totalBytes += entry.bytes;
  }
  return { assets: assets.sort(), totalBytes };
}