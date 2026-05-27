export function parseGameplayDebugAutostart(): {
  enabled: boolean;
  backend: 'legacy' | 'rapier' | null;
  seed: string | null;
} {
  try {
    const query = new URLSearchParams(window.location.search);
    const autostart = query.get('autostart');
    const enabled = autostart === 'driftbomb' || autostart === 'driftbomb_debug';
    const backendRaw = (query.get('physicsBackend') ?? '').toLowerCase();
    const backend = backendRaw === 'rapier' || backendRaw === 'legacy'
      ? backendRaw
      : null;
    const seed = query.get('seed');
    return { enabled, backend, seed };
  } catch {
    return { enabled: false, backend: null, seed: null };
  }
}
