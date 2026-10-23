/**
 * ModelOverrideStore -- in-memory + localStorage persistence for model
 * builder overrides. "Save to engine" serialises an override; boot merges
 * any persisted overrides onto the procedural model (see applyModelOverrides).
 */
import type { ModelOverride } from './ModelBuilderPanel';

const STORAGE_KEY = 'model-builder:overrides';

function readStore(): Record<string, ModelOverride> {
  try {
    const raw = (typeof localStorage !== 'undefined') ? localStorage.getItem(STORAGE_KEY) : null;
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') return parsed as Record<string, ModelOverride>;
  } catch {
    // ignore corrupt storage
  }
  return {};
}

function writeStore(store: Record<string, ModelOverride>): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // ignore quota errors
  }
}

export function saveModelOverride(override: ModelOverride): void {
  const store = readStore();
  store[override.modelKey] = override;
  writeStore(store);
}

export function loadModelOverride(modelKey: string): ModelOverride | null {
  const store = readStore();
  return store[modelKey] ?? null;
}

export function listModelOverrides(): ModelOverride[] {
  return Object.values(readStore());
}

export function clearModelOverrides(): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
