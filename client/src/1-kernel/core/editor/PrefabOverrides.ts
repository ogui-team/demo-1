// File: client/src/1-kernel/core/editor/PrefabOverrides.ts
//
// Milestone 5 — prefab override diff. Compare a base snapshot to an instance and
// emit property-level overrides (path → value); apply/revert them on a target.
// Pure JSON-path logic (no three.js), aligned to the IPrefabOverride contract.

import type { IPrefabOverride } from '../contracts/EditorContracts';
import type { ComponentTypeId } from '../contracts/EditorContracts';

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Emit an override for every leaf where `instance` differs from `base`. */
export function computeOverrideDiff(
  base: unknown,
  instance: unknown,
  componentType: ComponentTypeId = 0,
  targetEntityLocalId = '',
  basePath = '',
): IPrefabOverride[] {
  if (isObject(base) && isObject(instance)) {
    const out: IPrefabOverride[] = [];
    for (const key of Object.keys(instance)) {
      const path = basePath ? `${basePath}.${key}` : key;
      if (!(key in base)) out.push({ targetEntityLocalId, componentType, propertyPath: path, value: instance[key] });
      else out.push(...computeOverrideDiff(base[key], instance[key], componentType, targetEntityLocalId, path));
    }
    return out;
  }
  if (Array.isArray(base) && Array.isArray(instance)) {
    if (JSON.stringify(base) === JSON.stringify(instance)) return [];
    return [{ targetEntityLocalId, componentType, propertyPath: basePath, value: instance }];
  }
  if (base === instance) return [];
  return [{ targetEntityLocalId, componentType, propertyPath: basePath, value: instance }];
}

function setPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split('.');
  let node: Record<string, unknown> = target;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i]!;
    if (!isObject(node[key])) node[key] = {};
    node = node[key] as Record<string, unknown>;
  }
  node[parts[parts.length - 1]!] = value;
}

/** Apply overrides onto a target object (in place). */
export function applyOverrides(target: Record<string, unknown>, overrides: readonly IPrefabOverride[]): void {
  for (const override of overrides) setPath(target, override.propertyPath, override.value);
}

/** Overrides whose value differs from the base value at the same path. */
export function isOverridden(override: IPrefabOverride, baseValue: unknown): boolean {
  return override.value !== baseValue;
}