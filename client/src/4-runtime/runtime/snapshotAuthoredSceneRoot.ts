import type { Group, Object3D } from 'three';
import type { Entity } from '../../1-kernel/core/Entity';

type SceneOwner = Pick<Entity, 'type' | 'hasComponent' | 'getComponent'>;
type ResolveOwner = (id: string) => SceneOwner | undefined;
type SnapshotSceneRoot = (filter: (object: Object3D) => boolean) => Group | null;

const transientTypes = new Set(['localplayer', 'remoteplayer', 'player', 'editorplayermarker']);
const transientComponents = ['localPlayer', 'remotePlayer', 'dodPlayerAvatar', 'editorPlayerMarker'];

function isTransientOwner(owner: SceneOwner): boolean {
  if (transientTypes.has(owner.type.toLowerCase())
    || transientComponents.some((name) => owner.hasComponent(name))) {
    return true;
  }
  const tags: unknown = owner.getComponent('prefab')?.data.tags;
  const normalized = Array.isArray(tags)
    ? tags.filter((tag): tag is string => typeof tag === 'string').map((tag) => tag.toLowerCase())
    : [];
  return normalized.includes('runtime') && normalized.includes('player');
}

function isTransientObject(object: Object3D, resolveOwner: ResolveOwner): boolean {
  const data = object.userData;
  if (data.isGizmo || data.isSelectionOutline || data.editorTransient) return true;

  // PlayerModelSystem groups use playerId (a network ID, not necessarily an ECS
  // ID). Their explicit presentation flags remain valid after the ECS is gone.
  if (data.isPlayerModel === true || data.isLocalPlayerAvatar === true) return true;

  // EntityRenderer stamps entityId/entityType on roots AND multipart children.
  // Its root name is a fallback owner ID, never a source of substring type guesses.
  const ownerId = typeof data.entityId === 'string' && data.entityId.length > 0
    ? data.entityId
    : object.name.startsWith('entity_') ? object.name.slice(7) : undefined;
  const owner = ownerId ? resolveOwner(ownerId) : undefined;
  if (owner) return isTransientOwner(owner);

  // For orphan renderer objects only, retain the persisted owner classification.
  if (ownerId && typeof data.entityType === 'string'
    && transientTypes.has(data.entityType.toLowerCase())) return true;

  // Narrow legacy marker fallback; names containing "player" (including spawn
  // points, prefab names and opaque entity IDs) are deliberately not classified.
  return object.name === 'EditorPlayerMarker';
}

/**
 * Capture only authored scene content for WorldBuildService's raw THREE buffer.
 * The engine predicate visits top-level children only. Prune descendants on the
 * returned clone as well, without touching live scene objects or disposing shared
 * geometry/materials. ECS serialization filtering remains WorldBuildService's job.
 */
export function snapshotAuthoredSceneRoot(
  snapshot: SnapshotSceneRoot,
  resolveOwner: ResolveOwner,
): Group | null {
  const root = snapshot((object) => {
    // Preserve the existing top-level editor-overlay exclusions at this boundary.
    const name = object.name.toLowerCase();
    return !isTransientObject(object, resolveOwner)
      && !name.includes('gizmo') && !name.includes('selection');
  });
  if (!root) return null;

  const prune = (parent: Object3D): void => {
    // Do not mutate a children array while traversing it with Object3D.traverse.
    for (const child of [...parent.children]) {
      if (isTransientObject(child, resolveOwner)) parent.remove(child);
      else prune(child);
    }
  };
  prune(root);
  return root;
}
