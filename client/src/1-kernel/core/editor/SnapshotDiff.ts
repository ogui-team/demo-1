// File: client/src/1-kernel/core/editor/SnapshotDiff.ts
//
// Milestone 1 — differential snapshot engine.
//
// Structural diffing for NON-ECS serialized data (scene settings, component
// JSON, prefab overrides): compute a minimal RFC 6902-style patch between two
// snapshots and apply it back. ECS archetype-chunk deltas are deliberately NOT
// here — the ECS owns its chunk layout and copies whole chunks; this covers the
// plain-JSON half of the world, which is what the inspector and prefab diff need.

export type JsonPatchOp =
  | { op: 'add'; path: string; value: unknown }
  | { op: 'remove'; path: string }
  | { op: 'replace'; path: string; value: unknown }
  | { op: 'move'; from: string; path: string }
  | { op: 'copy'; from: string; path: string }
  | { op: 'test'; path: string; value: unknown };

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const deepEqual = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => deepEqual(item, b[index]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    return aKeys.length === bKeys.length && aKeys.every((key) => deepEqual(a[key], b[key]));
  }
  return false;
};

/** Compute the minimal patch that turns `before` into `after`. */
export function diffSnapshots(before: unknown, after: unknown, basePath = ''): JsonPatchOp[] {
  if (deepEqual(before, after)) return [];

  if (Array.isArray(before) && Array.isArray(after)) {
    const patch: JsonPatchOp[] = [];
    const shared = Math.min(before.length, after.length);
    for (let i = 0; i < shared; i++) {
      patch.push(...diffSnapshots(before[i], after[i], `${basePath}/${i}`));
    }
    for (let i = shared; i < after.length; i++) {
      patch.push({ op: 'add', path: `${basePath}/${i}`, value: after[i] });
    }
    for (let i = before.length - 1; i >= shared; i--) {
      patch.push({ op: 'remove', path: `${basePath}/${i}` });
    }
    return patch;
  }

  if (isPlainObject(before) && isPlainObject(after)) {
    const patch: JsonPatchOp[] = [];
    for (const key of Object.keys(after)) {
      const path = `${basePath}/${escapeToken(key)}`;
      if (!(key in before)) patch.push({ op: 'add', path, value: after[key] });
      else patch.push(...diffSnapshots(before[key], after[key], path));
    }
    for (const key of Object.keys(before)) {
      if (!(key in after)) patch.push({ op: 'remove', path: `${basePath}/${escapeToken(key)}` });
    }
    return patch;
  }

  return [{ op: 'replace', path: basePath || '', value: after }];
}

/** Apply a patch to `target` in place and return it. */
export function applyPatch<T>(target: T, patch: JsonPatchOp[]): T {
  for (const op of patch) {
    switch (op.op) {
      case 'add':
      case 'replace': {
        const parent = resolveParent(target, op.path);
        const key = lastToken(op.path);
        if (isPlainObject(parent)) parent[key] = op.value;
        else if (Array.isArray(parent) && key === '-') parent.push(op.value);
        else if (Array.isArray(parent)) parent[Number(key)] = op.value;
        break;
      }
      case 'remove': {
        const parent = resolveParent(target, op.path);
        const key = lastToken(op.path);
        if (Array.isArray(parent)) parent.splice(Number(key), 1);
        else if (isPlainObject(parent)) delete parent[key];
        break;
      }
      case 'move': {
        const value = getValue(target, op.from);
        applyPatch(target, [{ op: 'remove', path: op.from }]);
        applyPatch(target, [{ op: 'add', path: op.path, value }]);
        break;
      }
      case 'copy': {
        const value = getValue(target, op.from);
        applyPatch(target, [{ op: 'add', path: op.path, value: clone(value) }]);
        break;
      }
      case 'test': {
        if (!deepEqual(getValue(target, op.path), op.value)) {
          throw new Error(`SnapshotDiff: test failed at ${op.path}`);
        }
        break;
      }
    }
  }
  return target;
}

function escapeToken(token: string): string {
  return token.replace(/~/g, '~0').replace(/\//g, '~1');
}

function unescapeToken(token: string): string {
  return token.replace(/~1/g, '/').replace(/~0/g, '~');
}

function tokens(path: string): string[] {
  if (path === '' || path === '/') return [];
  return path.split('/').slice(1).map(unescapeToken);
}

function lastToken(path: string): string {
  const parts = tokens(path);
  return parts.length > 0 ? parts[parts.length - 1] : '';
}

function resolveParent(root: unknown, path: string): unknown {
  const parts = tokens(path);
  let node: unknown = root;
  for (let i = 0; i < parts.length - 1; i++) {
    node = isPlainObject(node) ? node[parts[i]] : (node as unknown[])[Number(parts[i])];
  }
  return node;
}

function getValue(root: unknown, path: string): unknown {
  const parts = tokens(path);
  let node: unknown = root;
  for (const part of parts) {
    node = isPlainObject(node) ? node[part] : (node as unknown[])[Number(part)];
  }
  return node;
}

function clone<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}