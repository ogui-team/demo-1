/**
 * Dev HMR boundary for the runtime.
 *
 * Registers accept handlers with webpack's Hot Module Replacement so that an
 * edit to a covered module reloads the affected runtime phase in place instead
 * of forcing a full page reload. Uncovered modules fall through to webpack's
 * normal full-reload behaviour; this module never declines an update globally.
 *
 * Reads `window.__reloadPhase` / `window.__reloadAllPhases` / `window.__PrefabSystem`
 * at call time to avoid stale closures after HMR replacement.
 */

export type HmrHotModule = {
  accept: (path?: string | string[], callback?: (...args: any[]) => void) => void;
  dispose?: (callback: (data: any) => void) => void;
  decline?: (path?: string | string[]) => void;
};

export interface HmrBoundaryHandle {
  hot: HmrHotModule;
  registered: boolean;
}

function resolveHot(hot?: HmrHotModule): HmrHotModule | undefined {
  if (hot) return hot;
  try {
    const m = (globalThis as any).module;
    if (m && m.hot) return m.hot as HmrHotModule;
  } catch {
    // ignore
  }
  try {
    const m = (window as any)?.module;
    if (m && m.hot) return m.hot as HmrHotModule;
  } catch {
    // ignore
  }
  return undefined;
}

function bootstrapFinished(): boolean {
  try {
    return !!(window as any)?.__bootstrapState;
  } catch {
    return false;
  }
}

export function registerHmrBoundary(hot?: HmrHotModule): HmrBoundaryHandle | null {
  const resolved = resolveHot(hot);
  if (!resolved || typeof resolved.accept !== 'function') {
    // No-op unless module.hot is available.
    return null;
  }

  const invokeReloadAll = (): void => {
    if (!bootstrapFinished()) {
      console.warn('[HMR] bootstrap not finished; skipping reload');
      return;
    }
    try {
      const fn = (window as any)?.__reloadAllPhases;
      if (typeof fn === 'function') {
        void fn();
      }
    } catch (error) {
      console.error('[HMR] reload failed:', error);
    }
    console.log('[HMR] runtime phases reloaded');
  };

  const reloadPhase = (phaseId: string): void => {
    if (!bootstrapFinished()) {
      console.warn('[HMR] bootstrap not finished; skipping reload');
      return;
    }
    try {
      const fn = (window as any)?.__reloadPhase;
      if (typeof fn === 'function') {
        void fn(phaseId);
      }
    } catch (error) {
      console.error('[HMR] reload failed:', error);
    }
  };

  // Per-phase boundaries (Phase B).
  const phaseAccepts: Array<[string, string]> = [
    ['../../bootstrap/phase3-gameplay', 'phase3'],
    ['../../bootstrap/phase4-networking', 'phase4'],
    ['../../bootstrap/phase5-ui', 'phase5'],
  ];
  for (const [p, phaseId] of phaseAccepts) {
    try {
      resolved.accept(p, () => {
        reloadPhase(phaseId);
        console.log(`[HMR] ${phaseId} reloaded`);
      });
    } catch {
      // fall through
    }
  }

  // All-phases fallback for cross-phase / runtime changes.
  try {
    resolved.accept('../bootstrapClientRuntime', invokeReloadAll);
  } catch {
    try {
      resolved.accept('./4-runtime/runtime/bootstrapClientRuntime', invokeReloadAll);
    } catch {
      // fall through
    }
  }

  if (typeof resolved.dispose === 'function') {
    resolved.dispose(() => {
      try {
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.setItem('__hmr_state', JSON.stringify({ timestamp: Date.now() }));
        }
      } catch {
        // ignore
      }
    });
  }

  return { hot: resolved, registered: true };
}

export const initHmrBoundary = registerHmrBoundary;
export const setupHmrBoundary = registerHmrBoundary;
export const installHmrBoundary = registerHmrBoundary;
export const HmrBoundary = registerHmrBoundary;
export default registerHmrBoundary;

// Auto-register when module.hot is present at evaluation time.
try {
  if (typeof module !== 'undefined' && (module as any)?.hot) {
    registerHmrBoundary((module as any).hot);
  }
} catch {
  // no-op
}
