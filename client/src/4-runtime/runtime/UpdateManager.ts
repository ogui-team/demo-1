/**
 * Production update manager (experimental, manual trigger only).
 *
 * Checks for a newer build via `/version.json` and, on manual apply, autosaves
 * the current session and reloads the page. True in-place hot swap is deferred.
 */

import { saveMap } from '@engine/4-runtime/runtime/foundation/Engine';

export interface VersionManifest {
  version?: string;
  hash?: string;
  buildHash?: string;
  chunkManifest?: string[];
}

export class UpdateManager {
  private currentVersion: string;
  private latestVersion: string | null = null;
  private latestManifest: VersionManifest | null = null;

  constructor(currentVersion?: string) {
    let fallback = 'dev';
    try {
      if (typeof __BUILD_VERSION__ !== 'undefined') {
        fallback = __BUILD_VERSION__;
      } else if (typeof window !== 'undefined' && (window as any).__BUILD_VERSION__) {
        fallback = (window as any).__BUILD_VERSION__;
      }
    } catch {
      // ignore
    }
    this.currentVersion = currentVersion || fallback;
  }

  async check(): Promise<boolean> {
    try {
      const response = await fetch('/version.json', { cache: 'no-store' });
      if (!response.ok) {
        return false;
      }
      const contentType = response.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        return false;
      }
      const data = (await response.json()) as VersionManifest;
      const latest = data?.version || data?.hash || data?.buildHash || null;
      if (!latest) {
        return false;
      }
      if (latest === this.currentVersion) {
        return false;
      }
      this.latestVersion = latest;
      this.latestManifest = data;
      return true;
    } catch {
      return false;
    }
  }

  getLatestVersion(): string | null {
    return this.latestVersion;
  }

  getLatestManifest(): VersionManifest | null {
    return this.latestManifest;
  }

  async apply(): Promise<void> {
    // Autosave via the existing crash-autosave slot before reloading.
    try {
      saveMap('crash-autosave');
    } catch {
      // best-effort
    }
    try {
      if (typeof window !== 'undefined') {
        window.location.reload();
      }
    } catch {
      // ignore
    }
  }
}

export function createUpdateManager(currentVersion?: string): UpdateManager {
  return new UpdateManager(currentVersion);
}

// Expose a default instance and manual triggers.
try {
  if (typeof window !== 'undefined') {
    const manager = createUpdateManager();
    (window as any).__UpdateManager = manager;
    (window as any).__checkUpdate = () => manager.check();
    (window as any).__applyUpdate = () => manager.apply();
  }
} catch {
  // no-op in non-browser contexts
}