// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  findEditorEntityRoot,
  resolveEditorEntityId,
} from '../../../client/src/4-runtime/editor/tools/EditorPickingService';
import { EditorPointerPicker } from '../../../client/src/4-runtime/editor/tools/EditorPointerPicker';
import { ViewportRaycastManager } from '../../../client/src/4-runtime/editor/tools/ViewportRaycastManager';
import { GizmoSystem } from '../../../client/src/4-runtime/editor/tools/GizmoSystem';
import { Entity } from '../../../client/src/1-kernel/core/public-api';

function makeCamera(): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 1000);
  camera.position.set(0, 0, 8);
  camera.lookAt(0, 0, 0);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  return camera;
}

describe('EditorPickingService — root resolution', () => {
  it('clicking any GLB sub-part resolves to the entity root id', () => {
    const root = new THREE.Group();
    root.name = 'entity_e9';
    root.userData.isEditorEntityRoot = true;
    root.userData.editorEntityId = 'e9';
    const mid = new THREE.Group();
    const leaf = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    root.add(mid);
    mid.add(leaf);
    expect(findEditorEntityRoot(leaf)).toBe(root);
    expect(resolveEditorEntityId(leaf)).toBe('e9');
  });

  it('falls back to entity_<id> name when nothing is stamped', () => {
    const root = new THREE.Group();
    root.name = 'entity_abc';
    const leaf = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    root.add(leaf);
    expect(resolveEditorEntityId(leaf)).toBe('abc');
  });

  it('falls back to stamped userData.entityId (EntityRenderer convention)', () => {
    const root = new THREE.Group();
    const leaf = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    leaf.userData.entityId = 'e42';
    root.add(leaf);
    expect(resolveEditorEntityId(leaf)).toBe('e42');
    expect(resolveEditorEntityId(new THREE.Mesh())).toBeNull();
  });
});

describe('EditorPointerPicker — unstamped child + instanced precheck', () => {
  it('selects the entity_<id> root for an unstamped composite child', () => {
    const picker = new EditorPointerPicker(new ViewportRaycastManager());
    const root = new THREE.Group();
    root.name = 'entity_e7';
    const leaf = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshBasicMaterial());
    root.add(leaf);
    const pick = picker.pick(new THREE.Vector2(0, 0), makeCamera(), { selectableObjects: [root] });
    expect(pick.kind).toBe('entity');
    expect(pick.entityId).toBe('e7');
  });

  it('does not sphere-reject a click on a distant INSTANCE', () => {
    const picker = new EditorPointerPicker(new ViewportRaycastManager());
    const instanced = new THREE.InstancedMesh(
      new THREE.BoxGeometry(2, 2, 2),
      new THREE.MeshBasicMaterial(),
      1,
    );
    // Mesh sits at x=10 (its GEOMETRY sphere is there); the only instance is
    // at world origin. Candidate IS the InstancedMesh, so the precheck takes
    // the geometry-sphere branch, which ignores instanceMatrix — without the
    // instanced bail the whole candidate is sphere-rejected. (A Group
    // candidate goes through Box3.setFromObject, which in r152 honours
    // InstancedMesh.boundingBox and was already instance-aware; that shape
    // cannot discriminate, which is why this case is built on the mesh.)
    instanced.position.set(10, 0, 0);
    instanced.setMatrixAt(0, new THREE.Matrix4().makeTranslation(-10, 0, 0));
    instanced.instanceMatrix.needsUpdate = true;
    instanced.name = 'entity_inst';
    // The render loop updates matrixWorld every frame in production; the
    // picker only refreshes ancestors of each candidate.
    instanced.updateMatrixWorld(true);
    const pick = picker.pick(new THREE.Vector2(0, 0), makeCamera(), { selectableObjects: [instanced] });
    expect(pick.kind).toBe('entity');
    expect(pick.entityId).toBe('inst');
  });
});

describe('GizmoSystem — abort/cancel end the coordinator drag and commit undo', () => {
  function makeGizmo() {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 1000);
    camera.position.set(0, 0, 0);
    camera.updateMatrixWorld(true);
    const livePosition = { x: 0, y: 0, z: -5 };
    const stateManager = {
      get: vi.fn((key: string) => {
        if (key.endsWith('.position')) return livePosition;
        if (key.endsWith('.rotation')) return { x: 0, y: 0, z: 0 };
        if (key.endsWith('.scale')) return { x: 1, y: 1, z: 1 };
        return undefined;
      }),
      set: vi.fn(() => true),
    };
    const modeManager = {
      getMode: vi.fn(() => 'editor'),
      registerListener: vi.fn(() => () => undefined),
    };
    // Not WorldGround: ground entities are transform-locked by design.
    const entity = new Entity('prop-1', 'prop');
    const gizmo = new GizmoSystem(scene, stateManager as never, modeManager as never, camera, { enableLogging: false });
    gizmo.setEntityManager({
      getEntity: () => entity,
      onEntityDestroyed: () => () => undefined,
      onEntityUpdated: () => () => undefined,
    } as never);
    const coordinator = {
      canUseGizmo: () => true,
      beginGizmoDrag: vi.fn(() => true),
      endGizmoDrag: vi.fn(() => true),
    };
    gizmo.setToolCoordinator(coordinator as never);
    gizmo.setSelectedEntityIds([entity.id]);
    const commits: unknown[] = [];
    gizmo.setOnEntityTransformCommitted((data) => { commits.push(data); });
    return { gizmo, entity, coordinator, commits, moveLiveTo: (to: { x: number; y: number; z: number }) => Object.assign(livePosition, to) };
  }

  it('abortDrag ends the coordinator drag (busyOwner cannot stick on gizmo)', () => {
    const { gizmo, coordinator } = makeGizmo();
    (gizmo as never as { isDraggingBody: boolean }).isDraggingBody = true;
    (gizmo as never as { abortDrag(): void }).abortDrag();
    expect(coordinator.endGizmoDrag).toHaveBeenCalledTimes(1);
    expect((gizmo as never as { isDraggingBody: boolean }).isDraggingBody).toBe(false);
    gizmo.destroy();
  });

  it('snapshot reads the MESH world transform, not the stale stateManager mirror (no grab jump)', () => {
    const { gizmo, entity } = makeGizmo();
    // Live-probed editor state: entity snapped to ground at y=270.05, but
    // the stateManager mirror still holds the pre-snap placement y=3
    // (kernel movement sync does not tick in the editor). A snapshot from
    // the mirror teleports the entity back to y=3 on the first drag move.
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    mesh.name = `entity_${entity.id}`;
    mesh.position.set(0, 270, 0);
    (gizmo as never as { scene: THREE.Scene }).scene.add(mesh);
    const snapshot = (gizmo as never as {
      getTransformSnapshot(id: string): { position: { x: number; y: number; z: number } } | null;
    }).getTransformSnapshot(entity.id);
    expect(snapshot?.position.y).toBeCloseTo(270);
    expect(snapshot?.position.y).not.toBeCloseTo(-5);
    gizmo.destroy();
  });

  it('arrow pointerdown arms the drag (raycaster aimed at down, not stale) and first move does not jump', () => {
    const { gizmo, entity } = makeGizmo();
    const g = gizmo as never as {
      scene: THREE.Scene;
      camera: THREE.PerspectiveCamera;
      raycaster: THREE.Raycaster;
      draggedAxis: string | null;
    };
    // Mesh at the entity's real position; the harness stateManager mirror
    // returns (0,0,-5) regardless — snapshot must come from the mesh.
    entity.setPosition({ x: 0, y: 0, z: -5 });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    mesh.name = `entity_${entity.id}`;
    mesh.position.set(0, 0, -5);
    g.scene.add(mesh);
    gizmo.enable();
    gizmo.setSelectedEntityIds([entity.id]);
    gizmo.setMode('translate');
    gizmo.updateGizmoVisuals();

    const canvas = document.createElement('canvas');
    canvas.setAttribute('data-engine-canvas', 'true');
    canvas.width = 800;
    canvas.height = 600;
    document.body.appendChild(canvas);
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => '' }) as DOMRect;

    // Deliberately stale ray: aimed backwards before the down event.
    g.raycaster.set(new THREE.Vector3(0, 0, 5), new THREE.Vector3(0, 0, 1));


    const downEv = new MouseEvent('mousedown', { bubbles: true, clientX: 503, clientY: 300, button: 0 });
    Object.defineProperty(downEv, 'target', { value: canvas });
    expect(gizmo.handlePointerDown(downEv)).toBe(true);
    expect(g.draggedAxis).toBe('x');
    expect(entity.getPosition()).toEqual({ x: 0, y: 0, z: -5 });

    const moveEv = new MouseEvent('mousemove', { bubbles: true, clientX: 543, clientY: 300, button: 0 });
    Object.defineProperty(moveEv, 'target', { value: canvas });
    gizmo.handlePointerMove(moveEv);
    const pos = entity.getPosition();
    expect(pos.x).toBeGreaterThan(0);
    expect(pos.x).toBeLessThan(2);
    expect(pos.y).toBeCloseTo(0);
    gizmo.destroy();
    canvas.remove();
  });

  it('cancelInteraction commits the live-applied transform (undo entry is not lost)', () => {
    const { gizmo, entity, commits, moveLiveTo } = makeGizmo();
    const g = gizmo as never as {
      isDraggingBody: boolean;
      dragSelectionIds: string[];
      dragStartSnapshots: Map<string, { position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number }; scale: { x: number; y: number; z: number } }>;
    };
    g.isDraggingBody = true;
    g.dragSelectionIds = [entity.id];
    g.dragStartSnapshots.set(entity.id, {
      position: { x: 0, y: 0, z: -5 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    });
    moveLiveTo({ x: 3, y: 0, z: -5 });

    gizmo.cancelInteraction('selection_changed');

    expect(commits).toHaveLength(1);
    const batch = commits[0] as { entities: Array<{ previousPosition: { x: number }; position: { x: number } }> };
    expect(batch.entities[0].previousPosition.x).toBe(0);
    expect(batch.entities[0].position.x).toBe(3);
    gizmo.destroy();
  });
});
