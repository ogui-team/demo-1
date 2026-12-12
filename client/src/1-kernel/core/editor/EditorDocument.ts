/**
 * EditorDocument — the ONE serializable editor truth (adapter schema).
 *
 * Layers: this is the document boundary, NOT a second runtime. The live
 * engine truth remains the ECS (`EntityManager`) + `SaveLoadManager`'s
 * `SavedWorldState`; this schema is the strict, pure-JSON shape the editor
 * mutates through commands and the viewport projects from. `SaveLoadManager`
 * adapts to/from it (`serializeEditorDocument` / `deserializeEditorDocument`)
 * so on-disk maps stay `SavedWorldState` v2.0 — no file-format break.
 *
 * Rules enforced here:
 *  - Pure JSON only: no THREE objects, no runtime player state, no functions.
 *  - Transforms are finite `[x,y,z]` tuples; NaN/Infinity are rejected, never
 *    clamped silently into a "jump".
 *  - Round trip: `deserialize(serialize(doc))` deep-equals `doc`.
 */

export type EditorVec3 = [number, number, number];

export interface EditorEntityRecord {
  id: string;
  assetId: string;
  name: string;
  /** ECS type, kept so the record round-trips back to an EntityData. */
  type: string;
  position: EditorVec3;
  rotationEuler: EditorVec3;
  scale: EditorVec3;
  tags: string[];
  /** JSON-cloneable component payload (opaque to the document). */
  props: Record<string, unknown>;
}

export interface EditorDocumentTerrain {
  /** Vertex-Y heightfield when the terrain is an editable plane mesh. */
  heights?: number[];
  vertexCount?: number;
  /** Opaque terrain/texture layer data owned by the terrain systems. */
  [key: string]: unknown;
}

export interface EditorDocument {
  version: 1;
  levelId: string;
  meta: {
    name: string;
    spawnPoint: EditorVec3;
  };
  terrain: EditorDocumentTerrain | null;
  environment: Record<string, unknown>;
  entities: EditorEntityRecord[];
}

/** Structural input: one serialised ECS entity (SaveLoadManager shape). */
export interface EditorEntitySource {
  id: string;
  type: string;
  active?: boolean;
  transform: {
    position: { x: number; y: number; z: number };
    rotation: { x: number; y: number; z: number };
    /** ECS Transform.scale is optional (undefined == unit scale). */
    scale?: { x: number; y: number; z: number } | undefined;
  };
  components: Record<string, { data?: Record<string, unknown> } | unknown>;
}

export function createEmptyEditorDocument(
  levelId: string,
  name = levelId,
  spawnPoint: EditorVec3 = [0, 1, 0],
): EditorDocument {
  return {
    version: 1,
    levelId,
    meta: { name, spawnPoint: [...spawnPoint] as EditorVec3 },
    terrain: null,
    environment: {},
    entities: [],
  };
}

function isFiniteVec3(value: unknown): value is EditorVec3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((component) => typeof component === 'number' && Number.isFinite(component))
  );
}

function componentData(
  components: EditorEntitySource['components'],
  name: string,
): Record<string, unknown> {
  const component = components[name] as { data?: Record<string, unknown> } | undefined;
  return component && typeof component === 'object' && component.data && typeof component.data === 'object'
    ? component.data
    : {};
}

function jsonClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function editorEntityRecordFromSource(source: EditorEntitySource): EditorEntityRecord {
  const render = componentData(source.components, 'render');
  const prefab = componentData(source.components, 'prefab');
  const placement = componentData(source.components, 'editorPlacement');
  const assetId =
    (typeof render.assetKey === 'string' && render.assetKey) ||
    (typeof prefab.assetKey === 'string' && prefab.assetKey) ||
    (typeof prefab.prefabId === 'string' && prefab.prefabId) ||
    source.type;
  const tags = Array.isArray(prefab.tags)
    ? prefab.tags.filter((tag): tag is string => typeof tag === 'string')
    : [];
  return {
    id: source.id,
    assetId,
    name: typeof placement.label === 'string' && placement.label ? placement.label : source.id,
    type: source.type,
    position: [source.transform.position.x, source.transform.position.y, source.transform.position.z],
    rotationEuler: [source.transform.rotation.x, source.transform.rotation.y, source.transform.rotation.z],
    scale: [source.transform.scale?.x ?? 1, source.transform.scale?.y ?? 1, source.transform.scale?.z ?? 1],
    tags,
    props: jsonClone(source.components) as Record<string, unknown>,
  };
}

export function editorDocumentFromEntities(
  entities: EditorEntitySource[],
  options: { levelId?: string; name?: string; spawnPoint?: EditorVec3; environment?: Record<string, unknown> } = {},
): EditorDocument {
  const levelId = options.levelId ?? 'untitled';
  return {
    version: 1,
    levelId,
    meta: {
      name: options.name ?? levelId,
      spawnPoint: options.spawnPoint ? [...options.spawnPoint] as EditorVec3 : [0, 1, 0],
    },
    terrain: null,
    environment: jsonClone(options.environment ?? {}),
    entities: entities.map(editorEntityRecordFromSource),
  };
}

export function entitySourceFromEditorRecord(record: EditorEntityRecord): EditorEntitySource {
  return {
    id: record.id,
    type: record.type,
    active: true,
    transform: {
      position: { x: record.position[0], y: record.position[1], z: record.position[2] },
      rotation: { x: record.rotationEuler[0], y: record.rotationEuler[1], z: record.rotationEuler[2] },
      scale: { x: record.scale[0], y: record.scale[1], z: record.scale[2] },
    },
    components: jsonClone(record.props) as EditorEntitySource['components'],
  };
}

/** Returns human-readable problems; empty array means valid. */
export function validateEditorDocument(doc: unknown): string[] {
  const errors: string[] = [];
  if (!doc || typeof doc !== 'object') return ['document is not an object'];
  const root = doc as Record<string, unknown>;
  if (root.version !== 1) errors.push(`unsupported version: ${String(root.version)}`);
  if (typeof root.levelId !== 'string' || root.levelId.length === 0) errors.push('levelId must be a non-empty string');
  const meta = root.meta as Record<string, unknown> | undefined;
  if (!meta || typeof meta !== 'object') {
    errors.push('meta is missing');
  } else {
    if (typeof meta.name !== 'string') errors.push('meta.name must be a string');
    if (!isFiniteVec3(meta.spawnPoint)) errors.push('meta.spawnPoint must be a finite [x,y,z]');
  }
  if (!Array.isArray(root.entities)) {
    errors.push('entities must be an array');
    return errors;
  }
  const seen = new Set<string>();
  root.entities.forEach((entity, index) => {
    const record = entity as Record<string, unknown>;
    const where = `entities[${index}]`;
    if (!record || typeof record !== 'object') {
      errors.push(`${where} is not an object`);
      return;
    }
    if (typeof record.id !== 'string' || record.id.length === 0) errors.push(`${where}.id must be a non-empty string`);
    else if (seen.has(record.id)) errors.push(`${where}.id duplicates an earlier entity: ${record.id}`);
    else seen.add(record.id);
    if (typeof record.assetId !== 'string') errors.push(`${where}.assetId must be a string`);
    for (const field of ['position', 'rotationEuler', 'scale'] as const) {
      if (!isFiniteVec3(record[field])) errors.push(`${where}.${field} must be a finite [x,y,z]`);
    }
    if (!Array.isArray(record.tags) || record.tags.some((tag) => typeof tag !== 'string')) {
      errors.push(`${where}.tags must be a string array`);
    }
    if (!record.props || typeof record.props !== 'object' || Array.isArray(record.props)) {
      errors.push(`${where}.props must be an object`);
    }
  });
  return errors;
}

export function serializeEditorDocument(doc: EditorDocument): string {
  const errors = validateEditorDocument(doc);
  if (errors.length > 0) throw new Error(`Cannot serialize invalid EditorDocument: ${errors.join('; ')}`);
  return JSON.stringify(doc);
}

export function deserializeEditorDocument(json: string): EditorDocument {
  const parsed = JSON.parse(json) as unknown;
  const errors = validateEditorDocument(parsed);
  if (errors.length > 0) throw new Error(`Cannot deserialize EditorDocument: ${errors.join('; ')}`);
  return parsed as EditorDocument;
}

/** Immutable deep copy — the play snapshot boundary (E5). */
export function cloneEditorDocument(doc: EditorDocument): EditorDocument {
  return deserializeEditorDocument(serializeEditorDocument(doc));
}
