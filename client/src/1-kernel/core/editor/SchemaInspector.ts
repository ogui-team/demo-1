// File: client/src/1-kernel/core/editor/SchemaInspector.ts
//
// Milestone 6 — schema-driven inspector. Reflection metadata → field list;
// multi-selection intersects schemas and flags mixed values. Pure, no DOM.

export type FieldType = 'number' | 'boolean' | 'string' | 'vec3' | 'color' | 'asset' | 'entity' | 'enum';

export interface FieldSchema {
  key: string;
  type: FieldType;
  label?: string;
  min?: number;
  max?: number;
  step?: number;
  group?: string;
  /** ShowIf predicate key (e.g. another field equals a value). */
  showIf?: { field: string; equals: unknown };
  /** Enum options when type === 'enum'. */
  options?: string[];
}

export type ComponentMeta = Record<string, FieldSchema>;

/** Build the ordered field list for one component's metadata. */
export function buildSchema(meta: ComponentMeta): FieldSchema[] {
  return Object.entries(meta).map(([key, field]) => ({ ...field, key }));
}

/**
 * Common schema across N components: fields present in EVERY schema with the
 * same type. Keys missing from any one are dropped (heterogeneous multi-select
 * shows only the intersection).
 */
export function commonSchema(schemas: ComponentMeta[]): FieldSchema[] {
  if (schemas.length === 0) return [];
  const first = buildSchema(schemas[0]!);
  return first.filter((field) => schemas.every((schema) => {
    const other = schema[field.key];
    return other && other.type === field.type;
  }));
}

/** True when the values for a field differ across a multi-selection. */
export function isMixed(values: unknown[]): boolean {
  if (values.length < 2) return false;
  const first = values[0];
  return values.some((value) => !deepEqual(value, first));
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-9;
  return false;
}

/** Apply a relative offset (+5) to a multi-selection of numeric field values. */
export function offsetValues(values: number[], delta: number): number[] {
  return values.map((value) => value + delta);
}