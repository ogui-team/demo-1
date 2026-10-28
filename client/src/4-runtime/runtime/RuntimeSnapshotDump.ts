// Structured runtime snapshot dump (replaces console-based dumping).
export interface RuntimeSnapshot {
  timestamp: number;
  state: Record<string, unknown>;
}

export function dumpRuntimeSnapshot(state: Record<string, unknown>): RuntimeSnapshot {
  const snapshot: RuntimeSnapshot = { timestamp: Date.now(), state };
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem('runtime_snapshot', JSON.stringify(snapshot));
    }
  } catch {
    // ignore storage failures
  }
  return snapshot;
}

export function loadRuntimeSnapshot(): RuntimeSnapshot | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem('runtime_snapshot');
      if (raw) return JSON.parse(raw) as RuntimeSnapshot;
    }
  } catch {
    // ignore
  }
  return null;
}
