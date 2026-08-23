export function safeSerializeHotReloadSnapshot(snapshot: unknown): Record<string, unknown> {
  try {
    const serialized = JSON.stringify(snapshot);
    const parsed = JSON.parse(serialized);

    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }

    return { snapshot: parsed };
  } catch (error) {
    console.error('[HMR] Snapshot serialization failed:', error);
    return {};
  }
}
