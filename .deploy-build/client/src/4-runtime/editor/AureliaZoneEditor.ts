/**
 * Editor visualisation and manipulation for Aurelia spawn zones.
 *
 * Each authored zone is projected into the ECS as a real, editable entity with
 * a `zoneVolume` component. That makes a zone appear in the Scene Hierarchy as
 * a normal row, be selectable, have its transform gizmo, and round-trip through
 * map serialization — which the existing `StaticLevelMarker` rows explicitly
 * cannot do, because those are `locked` and `serialize: false` read-only views
 * onto authored meshes.
 *
 * Alongside each entity sits a translucent ground ring sized to the zone
 * radius. The ring is the reason this exists: a 150m zone is invisible as a
 * bare transform handle, and the radius is the value most likely to need
 * tuning. It follows the entity, so dragging the handle drags the ring.
 *
 * Authoring flow
 * --------------
 * 1. Select a zone row in the Scene Hierarchy.
 * 2. Drag the gizmo to move it, or edit `radius` / `level` / `populationCap` /
 *    `locked` in the Inspector.
 * 3. Call `applyZoneEdits()` (exposed by the panel) to push the current
 *    component values back into the live zone registry, so the change takes
 *    effect this session without a rebuild.
 *
 * Re-running the world build re-seeds spawners from the zone table, which is
 * how a move becomes permanent.
 */

import * as THREE from 'three';
import { AURELIA_SPAWN_ZONES, type AureliaSpawnZone, type AureliaZoneId } from '../content/AureliaSpawnZones';
import { EDITOR_OVERLAY_GROUP_NAME } from './EditorOverlayVisibility';

export const ZONE_ENTITY_TYPE = 'AureliaZoneVolume';

interface ZoneEntityLike {
  id: string;
  type: string;
  addComponent(component: { name: string; data: Record<string, unknown> }): void;
  getComponent?(name: string): { data?: Record<string, unknown> } | undefined;
  getPosition?(): { x: number; y: number; z: number };
}

interface ZoneEntityManagerLike {
  createEntity(type: string, transform?: { position?: { x: number; y: number; z: number }; rotation?: { x: number; y: number; z: number } }): ZoneEntityLike | null;
  destroyEntity(idOrEntity: string | ZoneEntityLike): boolean;
  getEntity(id: string): ZoneEntityLike | undefined;
  getEntities?(): ZoneEntityLike[];
}

/** Ring appearance. Kept faint so it never competes with the terrain. */
const RING_COLOR = 0x5fd0c8;
const RING_COLOR_LOCKED = 0xd08a5f;
const RING_OPACITY = 0.34;
const RING_SEGMENTS = 96;
/** Lift the ring above the ground so it is not z-fighting with the terrain. */
const RING_Y_LIFT = 0.35;

export interface AureliaZoneEditorOptions {
  getEntityManager: () => ZoneEntityManagerLike | null;
  getScene: () => THREE.Scene | null;
  /** Emits EDITOR_HIERARCHY_INVALIDATED so the hierarchy panel re-renders. */
  notifyHierarchyChanged: () => void;
}

export class AureliaZoneEditor {
  private readonly getEntityManager: () => ZoneEntityManagerLike | null;
  private readonly getScene: () => THREE.Scene | null;
  private readonly notifyHierarchyChanged: () => void;

  private readonly entityIdByZone = new Map<AureliaZoneId, string>();
  private readonly ringByZone = new Map<AureliaZoneId, THREE.LineLoop>();
  private ringGroup: THREE.Group | null = null;

  constructor(options: AureliaZoneEditorOptions) {
    this.getEntityManager = options.getEntityManager;
    this.getScene = options.getScene;
    this.notifyHierarchyChanged = options.notifyHierarchyChanged;
  }

  /**
   * Project every authored zone into the scene. Idempotent: re-running drops
   * the previous entities and rings first, so repeated editor entries do not
   * accumulate duplicates.
   *
   * @param parent Optional group to parent the rings under. Pass the active
   *   level group so `clearActiveLevel()` detaches the rings along with the
   *   rest of the world instead of leaving them floating in the scene.
   */
  sync(parent?: THREE.Object3D): void {
    const entityManager = this.getEntityManager();
    const scene = this.getScene();
    if (!entityManager || !scene) return;

    this.clear();

    this.ringGroup = new THREE.Group();
    // The name `EditorOverlayVisibility` looks for. It is what makes the rings
    // suppressible in play mode: a group with this exact name has its `visible`
    // flag driven by the mode listener, and both overlay systems hang off the
    // same name so one flag reaches all of them.
    this.ringGroup.name = EDITOR_OVERLAY_GROUP_NAME;
    (parent ?? scene).add(this.ringGroup);

    for (const zone of AURELIA_SPAWN_ZONES) {
      const entity = entityManager.createEntity(ZONE_ENTITY_TYPE, {
        position: { x: zone.x, y: 0, z: zone.z },
        rotation: { x: 0, y: 0, z: 0 },
      });
      if (!entity) continue;

      entity.addComponent({
        name: 'zoneVolume',
        data: {
          zoneId: zone.id,
          label: zone.label,
          biome: zone.biome,
          radius: zone.radius,
          level: zone.level,
          levelVariance: zone.levelVariance,
          populationCap: zone.populationCap,
          spawnRadius: zone.spawnRadius,
          spawnerCount: zone.spawnerCount,
          locked: zone.locked,
          roster: zone.roster.map((entry) => ({ ...entry })),
        },
      });
      entity.addComponent({
        name: 'editorPlacement',
        data: {
          // Serializable: a zone is authored content, not a read-only view
          // onto generated geometry, so it must survive a map save.
          serialize: true,
          kind: 'spawn-zone',
          entityType: ZONE_ENTITY_TYPE,
          authority: 'local',
          label: zone.label,
        },
      });
      entity.addComponent({ name: 'editorProperties', data: { visible: true } });

      this.entityIdByZone.set(zone.id, entity.id);
      this.ringByZone.set(zone.id, this.createRing(zone));
    }

    this.notifyHierarchyChanged();
  }

  /**
   * Tear down every zone entity and ring.
   *
   * Sweeps the entity manager for `AureliaZoneVolume` rows in addition to the
   * ids this instance created. Zone entities are `serialize: true`, so a world
   * buffer restore can bring a set back that this instance never made; without
   * the sweep those orphans survive every subsequent `sync()` and the Scene
   * Hierarchy accumulates duplicate zones across P-cycles.
   */
  clear(): void {
    const entityManager = this.getEntityManager();
    if (entityManager) {
      for (const entityId of this.entityIdByZone.values()) {
        entityManager.destroyEntity(entityId);
      }
      for (const entity of entityManager.getEntities?.() ?? []) {
        if (entity.type === ZONE_ENTITY_TYPE) {
          entityManager.destroyEntity(entity.id);
        }
      }
    }
    this.entityIdByZone.clear();

    if (this.ringGroup) {
      for (const ring of this.ringByZone.values()) {
        ring.geometry.dispose();
        (ring.material as THREE.Material).dispose();
      }
      this.ringGroup.removeFromParent();
      this.ringGroup = null;
    }
    this.ringByZone.clear();
  }

  /**
   * Build a flat ring on the ground sized to the zone radius.
   *
   * Rebuilt on radius change rather than scaled, so the line weight stays
   * constant regardless of zone size — a scaled ring on a 300m zone renders as
   * a hairline while a 40m one renders as a blob.
   */
  private createRing(zone: AureliaSpawnZone): THREE.LineLoop {
    const positions = new Float32Array(RING_SEGMENTS * 3);
    for (let i = 0; i < RING_SEGMENTS; i++) {
      const theta = (i / RING_SEGMENTS) * Math.PI * 2;
      positions[i * 3] = Math.cos(theta) * zone.radius;
      positions[i * 3 + 1] = RING_Y_LIFT;
      positions[i * 3 + 2] = Math.sin(theta) * zone.radius;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    const material = new THREE.LineBasicMaterial({
      color: zone.locked ? RING_COLOR_LOCKED : RING_COLOR,
      transparent: true,
      opacity: RING_OPACITY,
      // The ring is an editor overlay: it must stay visible through terrain
      // so a zone on the far side of a hill is still locatable.
      depthWrite: false,
      depthTest: false,
    });

    const ring = new THREE.LineLoop(geometry, material);
    ring.name = `ZoneRing_${zone.id}`;
    ring.position.set(zone.x, 0, zone.z);
    ring.renderOrder = 1000;
    // A zone handle must be grabbable in the viewport, but the ring itself is
    // decoration; the ECS entity carries the transform.
    ring.userData.editorNonPickable = true;
    this.ringGroup?.add(ring);
    return ring;
  }

  /**
   * Re-apply ring transforms and radii from the current entity state.
   *
   * Called every editor frame: the gizmo moves the ECS entity, and the ring has
   * to follow it or dragging a zone would detach its own radius indicator.
   */
  refreshFromEntities(): void {
    const entityManager = this.getEntityManager();
    if (!entityManager) return;

    for (const [zoneId, entityId] of this.entityIdByZone) {
      const ring = this.ringByZone.get(zoneId);
      if (!ring) continue;
      const position = entityManager.getEntity(entityId)?.getPosition?.();
      if (!position) continue;
      ring.position.set(position.x, 0, position.z);
    }
  }

  /** Resize a ring to match a zone's edited radius. */
  setRadius(zoneId: AureliaZoneId, radius: number): void {
    const existing = this.ringByZone.get(zoneId);
    if (!existing) return;
    const zone = AURELIA_SPAWN_ZONES.find((entry) => entry.id === zoneId);
    if (!zone) return;
    const replacement = this.createRing({ ...zone, radius: Math.max(1, radius) });
    // createRing added the new ring to the group; drop the stale one.
    existing.removeFromParent();
    existing.geometry.dispose();
    (existing.material as THREE.Material).dispose();
    this.ringByZone.set(zoneId, replacement);
  }

  /** Entity ids currently representing zones, for selection and deletion. */
  getZoneEntityIds(): string[] {
    return Array.from(this.entityIdByZone.values());
  }

  getEntityIdForZone(zoneId: AureliaZoneId): string | null {
    return this.entityIdByZone.get(zoneId) ?? null;
  }
}
