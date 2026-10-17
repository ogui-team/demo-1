import { type Vec3 } from '../sessionContracts';

export interface WorldObjectState {
  id: string;
  entityType: string;
  position: Vec3;
  rotation: Vec3;
  renderData: { meshType: string; color: number; geometry: Record<string, unknown> };
  components?: Record<string, Record<string, unknown>>;
  metadata?: Record<string, unknown>;
}

export function getWorldObjectHalfExtents(
  worldObject: WorldObjectState,
  readFiniteNumber: (value: unknown) => number | undefined,
): Vec3 {
  const geometry = worldObject.renderData?.geometry ?? {};
  const width = readFiniteNumber(geometry.width) ?? readFiniteNumber(geometry.size) ?? 1;
  // Some geometry payloads use `length` to represent the vertical dimension.
  const lengthUsedAsHeight = readFiniteNumber(geometry.length);
  const height = readFiniteNumber(geometry.height) ?? lengthUsedAsHeight ?? width;
  const depth = readFiniteNumber(geometry.depth) ?? readFiniteNumber(geometry.size) ?? width;
  const radius = readFiniteNumber(geometry.radius)
    ?? readFiniteNumber(geometry.radiusTop)
    ?? readFiniteNumber(geometry.radiusBottom)
    ?? Math.max(width, depth) * 0.5;

  switch (worldObject.renderData?.meshType) {
    case 'sphere':
      return { x: radius, y: radius, z: radius };
    case 'cylinder':
    case 'cone':
    case 'capsule':
      return { x: radius, y: Math.max(height * 0.5, radius), z: radius };
    default:
      return { x: width * 0.5, y: height * 0.5, z: depth * 0.5 };
  }
}

export function createWorldObjectFromRequest(
  data: Record<string, unknown>,
  actorId: string,
  nextWorldObjectId: (actorId: string) => string,
  readFiniteNumber: (value: unknown) => number | undefined,
): WorldObjectState | null {
  const entityType = typeof data.entityType === 'string' ? data.entityType.trim() : '';
  const renderData = readWorldObjectRenderData(data.renderData, readFiniteNumber);
  if (!entityType || !renderData) {
    return null;
  }

  return {
    id: readRequestedWorldObjectId(data.id) ?? nextWorldObjectId(actorId),
    entityType,
    position: readWorldObjectVector(data.position, { x: 0, y: 1, z: 0 }, readFiniteNumber),
    rotation: readWorldObjectVector(data.rotation, { x: 0, y: 0, z: 0 }, readFiniteNumber),
    renderData,
    components: readWorldObjectComponents(data.components),
    metadata: data.metadata && typeof data.metadata === 'object'
      ? { ...(data.metadata as Record<string, unknown>) }
      : undefined,
  };
}

/** Longest id a client may ask its own placement to carry. */
const MAX_REQUESTED_WORLD_OBJECT_ID_LENGTH = 128;

/**
 * The id a client asked its OWN placement to carry, or null to mint one.
 *
 * WHY THIS IS ACCEPTED AT ALL — THE DOUBLE-SPAWN ROOT
 * ---------------------------------------------------
 * Every client edge spawns the entity FIRST, at its local id
 * (`EntityManager`: `entity_<n>_<epoch>`), and then sends
 * `WORLD_OBJECT_PLACE` with that id — `PrefabPlacementSystem.finalizePlacedEntity`,
 * `ObjectCreatorSystem.spawn`, and `EditorAuthorityCoordinator` all do. The
 * server used to ignore it and mint `world_object_<session>_<actor>_<seq>`,
 * then `broadcastAll` the result back to the sender. The sender's own echo
 * therefore carried an id no local entity matched, so
 * `spawnOrUpdateRemoteObject` took its "new remote object" branch and built a
 * SECOND copy beside the one already on screen — the editor's double spawn.
 * The same mismatch silently broke everything that followed: the sender's
 * later `WORLD_OBJECT_UPDATE` / `_REMOVE` name the local id the server never
 * stored, so moves never replicated and removes never removed — ghosts.
 *
 * Honoring the requested id closes the loop: echo id == local id == the id in
 * every subsequent message the sender produces, so the echo lands in
 * `applyRemoteUpdate` instead of the spawn branch. The id is a KEY, not
 * state: the object's content is still built and validated by
 * `createWorldObjectFromRequest`, and the write is still gated by
 * `canClientMutateWorldObject` at the call site, which refuses an id that
 * exists and belongs to someone else. The lobby path — which has no
 * ownership model yet — gates on existence alone before creating.
 *
 * Validated like every other remote read in this file: a bounded string in a
 * boring charset, or null and fall back to the mint.
 */
export function readRequestedWorldObjectId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const id = value.trim();
  if (id.length === 0 || id.length > MAX_REQUESTED_WORLD_OBJECT_ID_LENGTH) return null;
  if (!/^[A-Za-z0-9_.:-]+$/.test(id)) return null;
  return id;
}

function readWorldObjectComponents(value: unknown): Record<string, Record<string, unknown>> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const out: Record<string, Record<string, unknown>> = {};
  for (const [componentName, componentData] of Object.entries(value as Record<string, unknown>)) {
    if (!componentData || typeof componentData !== 'object' || Array.isArray(componentData)) {
      continue;
    }
    out[componentName] = { ...(componentData as Record<string, unknown>) };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function nextWorldObjectId(sessionId: string, sequence: number, actorId: string): string {
  return `world_object_${sessionId}_${actorId}_${sequence}`;
}

function readWorldObjectVector(
  value: unknown,
  fallback: Vec3,
  readFiniteNumber: (value: unknown) => number | undefined,
): Vec3 {
  const vector = (value ?? {}) as Partial<Vec3>;
  return {
    x: readFiniteNumber(vector.x) ?? fallback.x,
    y: readFiniteNumber(vector.y) ?? fallback.y,
    z: readFiniteNumber(vector.z) ?? fallback.z,
  };
}

function readWorldObjectRenderData(
  value: unknown,
  readFiniteNumber: (value: unknown) => number | undefined,
): WorldObjectState['renderData'] | null {
  const renderData = (value ?? {}) as {
    meshType?: unknown;
    color?: unknown;
    geometry?: unknown;
  };
  if (typeof renderData.meshType !== 'string') {
    return null;
  }

  return {
    meshType: renderData.meshType,
    color: readFiniteNumber(renderData.color) ?? 0xffffff,
    geometry: renderData.geometry && typeof renderData.geometry === 'object'
      ? { ...(renderData.geometry as Record<string, unknown>) }
      : {},
  };
}