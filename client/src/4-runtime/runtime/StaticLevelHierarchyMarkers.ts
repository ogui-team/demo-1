import * as THREE from 'three';

/**
 * Static level geometry (forest arena trees/rocks, ground, barriers, firepits)
 * is authored as direct Three.js meshes inside a level group, so it never
 * appears in the ECS-driven Scene Hierarchy.
 *
 * This service projects the top-level static mesh categories of an active level
 * group into locked, non-rendering ECS marker entities. That makes the authored
 * level contents discoverable in the hierarchy WITHOUT pretending they are
 * transformable/serializable content: the markers carry
 * `editorPlacement.serialize = false` and a `locked` component, so transform,
 * delete, undo/redo and map serialization all leave them alone.
 *
 * Markers are re-created per level group and destroyed together with the level.
 */
export interface StaticLevelMarkerEntityLike {
  id: string;
  addComponent(component: { name: string; data: Record<string, unknown> }): void;
  touch?(): void;
}

export interface StaticLevelMarkerEntityManagerLike {
  createEntity(type: string, transform?: { position?: { x: number; y: number; z: number }; rotation?: { x: number; y: number; z: number } }): StaticLevelMarkerEntityLike | null;
  destroyEntity(idOrEntity: string | StaticLevelMarkerEntityLike): boolean;
}

export interface StaticLevelHierarchyMarkerOptions {
  getEntityManager: () => StaticLevelMarkerEntityManagerLike | null;
  /** Emits EDITOR_HIERARCHY_INVALIDATED so the hierarchy panel re-renders. */
  notifyHierarchyChanged: () => void;
  /**
   * Parents a category marker under its level marker so the hierarchy reads as
   * a tree (`Level` > `Trees`/`Rocks`/`Buildings`) instead of a flat list of
   * sibling rows. Omitted when no SceneGraph is available; markers then stay
   * unparented, which the hierarchy panel still renders correctly.
   */
  reparentEntity?: (entityId: string, parentId: string) => void;
}

const MARKER_PREFIX = 'static_level_marker';

/**
 * The match key of the top-level "(Static Geometry)" row: every mesh under the
 * level group, not one category.
 */
const LEVEL_MARKER_ALL_CATEGORIES = '*';

/**
 * Markers are cheap, but a runaway level must not spawn thousands of rows.
 *
 * Sized for the largest authored level: Aurelia Frontier produces 24 categories
 * (terrain, ocean, roads, three towns, the citadel, the fort, five outposts,
 * vendor stalls, the river, plus nine instanced batches) and one level row on
 * top. The previous limit of 24 silently truncated the last category, so the
 * panel appeared to be missing content for no visible reason.
 */
const MAX_MARKERS_PER_LEVEL = 48;

export class StaticLevelHierarchyMarkers {
  private readonly getEntityManager: () => StaticLevelMarkerEntityManagerLike | null;
  private readonly notifyHierarchyChanged: () => void;
  private readonly reparentEntity?: (entityId: string, parentId: string) => void;
  private markerIdsByLevel = new Map<string, string[]>();
  /** Kept so the hierarchy visibility toggle can reach the real meshes. */
  private levelGroupById = new Map<string, THREE.Group>();
  private categoryByMarkerId = new Map<string, string>();

  constructor(options: StaticLevelHierarchyMarkerOptions) {
    this.getEntityManager = options.getEntityManager;
    this.notifyHierarchyChanged = options.notifyHierarchyChanged;
    this.reparentEntity = options.reparentEntity;
  }

  /**
   * Register a freshly built level group. Idempotent per group: re-registering
   * the same group first drops the previous markers for it.
   */
  registerLevelGroup(levelGroup: THREE.Group | null): void {
    if (!levelGroup) return;
    this.clearLevelGroup(levelGroup);
    this.pruneStaleLevels();

    const entityManager = this.getEntityManager();
    if (!entityManager) return;

    const summary = this.summarizeGroup(levelGroup);
    const levelId = levelGroup.uuid;
    const levelLabel = typeof levelGroup.userData.staticLevelLabel === 'string'
      ? levelGroup.userData.staticLevelLabel
      : levelGroup.name || 'Static Level';
    const createdIds: string[] = [];

    const createMarker = (
      suffix: string,
      label: string,
      category: string,
      position: { x: number; y: number; z: number },
    ): string | null => {
      const entity = entityManager.createEntity('StaticLevelMarker', {
        position: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
      });
      if (!entity) return null;

      entity.addComponent({
        name: 'editorPlacement',
        data: {
          // Non-serializable: this is a read-only view onto authored level
          // geometry, never an editable scene object.
          serialize: false,
          kind: 'static-level',
          entityType: 'StaticLevelMarker',
          authority: 'local',
          label,
        },
      });
      entity.addComponent({
        name: 'editorProperties',
        data: { visible: true },
      });
      entity.addComponent({
        name: 'locked',
        data: { reason: 'static_level_geometry', immovable: true },
      });
      entity.addComponent({
        name: 'staticLevelMarker',
        data: {
          levelId,
          levelLabel,
          category,
          objectName: suffix,
          instanceCount: 1,
          centroid: position,
        },
      });

      this.categoryByMarkerId.set(entity.id, category);
      createdIds.push(entity.id);
      // Nest the category under its level so the panel renders a tree.
      // Reparenting happens after the level marker exists (see below), so this
      // is deferred rather than done inline.
      return entity.id;
    };

    const levelMarker = entityManager.createEntity('StaticLevelMarker', {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
    });
    if (levelMarker) {
      levelMarker.addComponent({
        name: 'editorPlacement',
        data: {
          serialize: false,
          kind: 'static-level',
          entityType: 'StaticLevelMarker',
          authority: 'local',
          label: `${levelLabel} (Static Geometry)`,
        },
      });
      levelMarker.addComponent({ name: 'editorProperties', data: { visible: true } });
      levelMarker.addComponent({
        name: 'locked',
        data: { reason: 'static_level_geometry', immovable: true },
      });
      levelMarker.addComponent({
        name: 'staticLevelMarker',
        data: { levelId, levelLabel, category: 'Level', objectName: levelGroup.name ?? levelLabel, instanceCount: 1 },
      });
      // The level row toggles EVERY mesh under the level group, so it is
      // registered against the all-categories sentinel. Without this the eye
      // on the top-level row fell through to the entity branch, where a
      // marker that has no mesh of its own can do nothing.
      this.categoryByMarkerId.set(levelMarker.id, LEVEL_MARKER_ALL_CATEGORIES);
      createdIds.push(levelMarker.id);
    }

    const categoryMarkerIds: string[] = [];
    for (const entry of summary.categories) {
      if (createdIds.length >= MAX_MARKERS_PER_LEVEL) break;
      // The third argument is the MATCH KEY read back by `setMarkerVisible`.
      // It used to be `entry.label` — the display string, which for any
      // multi-mesh category is `Category (count)` — so the comparison against
      // `userData.staticLevelCategory` never matched and the eye silently did
      // nothing on Trees, Rocks, Roads, towns and every prop bucket. The label
      // stays display-only; the raw category is the key.
      const markerId = createMarker(entry.category, entry.label, entry.category, entry.centroid);
      if (markerId) categoryMarkerIds.push(markerId);
    }

    // Every category marker hangs off the single level marker. Doing this after
    // the level marker is created keeps `createMarker` free of ordering rules.
    if (levelMarker && this.reparentEntity) {
      for (const markerId of categoryMarkerIds) {
        try {
          this.reparentEntity(markerId, levelMarker.id);
        } catch (error) {
          console.warn('[StaticLevelHierarchyMarkers] Failed to nest category marker', { markerId, error });
        }
      }
    }

    this.levelGroupById.set(levelId, levelGroup);
    this.markerIdsByLevel.set(levelId, createdIds);
    if (createdIds.length > 0) {
      this.notifyHierarchyChanged();
    }
  }

  /**
   * Show/hide the real meshes behind a marker row. Static level markers have no
   * entity mesh of their own, so the eye icon is routed to the underlying
   * level-group meshes of the same category.
   */
  setMarkerVisible(markerId: string, visible: boolean): boolean {
    const category = this.categoryByMarkerId.get(markerId);
    if (!category) return false;

    const levelId = this.findLevelIdForMarker(markerId);
    const levelGroup = levelId ? this.levelGroupById.get(levelId) : null;
    if (!levelGroup) return false;

    // The level row's sentinel matches every mesh in the group; a category row
    // matches only its own `staticLevelCategory`.
    const matchAll = category === LEVEL_MARKER_ALL_CATEGORIES;
    let changed = 0;
    levelGroup.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      if (!matchAll && object.userData.staticLevelCategory !== category) return;
      object.userData.editorHidden = !visible;
      object.visible = visible && object.userData.forceHidden !== true;
      changed += 1;
    });
    return changed > 0;
  }

  private findLevelIdForMarker(markerId: string): string | null {
    for (const [levelId, ids] of this.markerIdsByLevel.entries()) {
      if (ids.includes(markerId)) return levelId;
    }
    return null;
  }

  /**
   * A hard runtime reset clears the whole EntityManager, which silently
   * invalidates previously created markers. Drop those stale entries so a later
   * clear cannot try to destroy entities that no longer exist.
   */
  private pruneStaleLevels(): void {
    const entityManager = this.getEntityManager();
    if (!entityManager) return;

    const liveIds = new Set<string>();
    try {
      const entities = (entityManager as { getEntities?: () => Array<{ id: string }> }).getEntities?.();
      for (const entity of entities ?? []) {
        liveIds.add(entity.id);
      }
    } catch {
      return;
    }

    for (const [levelId, ids] of [...this.markerIdsByLevel.entries()]) {
      if (ids.some((id) => liveIds.has(id))) continue;
      this.markerIdsByLevel.delete(levelId);
      this.levelGroupById.delete(levelId);
      for (const id of ids) {
        this.categoryByMarkerId.delete(id);
      }
    }
  }

  /** Remove all markers created for a level group (call before disposing it). */
  clearLevelGroup(levelGroup: THREE.Group | null): void {
    if (!levelGroup) return;
    this.clearLevelId(levelGroup.uuid);
  }

  clearAll(): void {
    for (const levelId of [...this.markerIdsByLevel.keys()]) {
      this.clearLevelId(levelId);
    }
  }

  private clearLevelId(levelId: string): void {
    const ids = this.markerIdsByLevel.get(levelId);
    if (!ids || ids.length === 0) {
      this.markerIdsByLevel.delete(levelId);
      return;
    }

    const entityManager = this.getEntityManager();
    if (entityManager) {
      for (const id of ids) {
        try {
          entityManager.destroyEntity(id);
        } catch (error) {
          console.warn('[StaticLevelHierarchyMarkers] Failed to destroy marker', { id, error });
        }
        this.categoryByMarkerId.delete(id);
      }
    }
    this.markerIdsByLevel.delete(levelId);
    this.levelGroupById.delete(levelId);
    this.notifyHierarchyChanged();
  }

  /**
   * Group the level group's direct Mesh descendants by `userData.staticLevelCategory`
   * and compute a centroid per category for a readable hierarchy label.
   */
  private summarizeGroup(levelGroup: THREE.Group): {
    categories: Array<{ category: string; name: string; label: string; centroid: { x: number; y: number; z: number } }>;
  } {
    const byCategory = new Map<string, { count: number; x: number; y: number; z: number; firstName: string }>();

    levelGroup.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      const category = typeof object.userData.staticLevelCategory === 'string'
        ? object.userData.staticLevelCategory
        : null;
      if (!category) return;

      const existing = byCategory.get(category) ?? { count: 0, x: 0, y: 0, z: 0, firstName: object.name || category };
      existing.count += 1;
      existing.x += object.position.x;
      existing.y += object.position.y;
      existing.z += object.position.z;
      if (!existing.firstName) existing.firstName = object.name || category;
      byCategory.set(category, existing);
    });

    const categories = [...byCategory.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([category, data]) => ({
        // The raw category is the identity shared with
        // `userData.staticLevelCategory` on the meshes; `label` is display.
        category,
        name: data.firstName,
        label: data.count > 1 ? `${category} (${data.count})` : category,
        centroid: {
          x: data.x / data.count,
          y: data.y / data.count,
          z: data.z / data.count,
        },
      }));

    return { categories };
  }
}
