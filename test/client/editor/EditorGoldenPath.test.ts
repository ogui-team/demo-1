// @vitest-environment happy-dom
/**
 * E5-T2 golden path (in-process twin of `.editor-repro.mjs` steps 2-5):
 * place -> select/move -> sculpt -> P-snapshot isolation -> back to edit ->
 * undo. The live browser P-toggle is covered by scripts/subsystems-scorecard
 * stage e1; this suite pins the document/command/projector contract the
 * repro asserts, without a dev server.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  cloneEditorDocument,
  createEmptyEditorDocument,
  type EditorDocument,
} from '../../../client/src/1-kernel/core/editor/EditorDocument';
import { EditorViewportProjector } from '../../../client/src/4-runtime/editor/document/EditorViewportProjector';
import {
  EditorCommandBus,
  TransformEntityCommand,
  type EditorEntityCommandServices,
} from '../../../client/src/4-runtime/editor/commands/EditorEntityTransactions';
import { EditorCommandHistory } from '../../../client/src/4-runtime/editor/commands/EditorCommandHistory';
import { TerrainPenTool } from '../../../client/src/4-runtime/editor/tools/TerrainPenTool';
import { TerrainHeightProvider } from '../../../client/src/0-foundation/foundation/TerrainHeightProvider';

function fakeServices(doc: EditorDocument): EditorEntityCommandServices {
  // Minimal ECS facade over the document: transforms write back into records.
  const byId = (id: string) => doc.entities.find((e) => e.id === id) ?? null;
  return {
    entityManager: {
      getEntity: (id: string) => {
        const record = byId(id);
        if (!record) return null;
        return {
          id,
          setPosition: (v: { x: number; y: number; z: number }) => { record.position = [v.x, v.y, v.z]; },
          setRotation: (v: { x: number; y: number; z: number }) => { record.rotationEuler = [v.x, v.y, v.z]; },
          setScale: (v: { x: number; y: number; z: number }) => { record.scale = [v.x, v.y, v.z]; },
        } as never;
      },
      destroyEntity: () => true,
      createEntityFromData: () => { throw new Error('unused in golden path'); },
    },
  };
}

describe('Editor golden path', () => {
  it('place 2 -> move -> sculpt -> play snapshot isolated -> edit intact -> undo restores', () => {
    const doc = createEmptyEditorDocument('golden', 'Golden');
    doc.entities = [
      { id: 'a', assetId: 'rock', name: 'A', type: 'prop', position: [1, 0, 1], rotationEuler: [0, 0, 0], scale: [1, 1, 1], tags: [], props: {} },
      { id: 'b', assetId: 'tree', name: 'B', type: 'prop', position: [-2, 0, 3], rotationEuler: [0, 1, 0], scale: [1, 1, 1], tags: [], props: {} },
    ];

    const parent = new THREE.Group();
    const projector = new EditorViewportProjector(parent, () => new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1)));
    projector.sync(doc);
    expect(projector.count).toBe(2);
    expect(projector.getEntityRoot('a')!.position.toArray()).toEqual([1, 0, 1]);

    // Move A through the command bus (doc mutated by redo via services).
    const bus = new EditorCommandBus(new EditorCommandHistory(50));
    const services = fakeServices(doc);
    const move = new TransformEntityCommand('Move A', [{
      id: 'a',
      before: { position: { x: 1, y: 0, z: 1 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      after: { position: { x: 4, y: 0, z: 1 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
    }], services);
    bus.commit(move);
    projector.sync(doc);
    expect(projector.getEntityRoot('a')!.position.toArray()).toEqual([4, 0, 1]);
    expect(projector.getEntityRoot('b')!.position.toArray()).toEqual([-2, 0, 3]);

    // Sculpt terrain slightly; placement height provider must agree.
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    const tool = new TerrainPenTool({ scene, camera, enabled: true });
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(10, 10, 2, 2).rotateX(-Math.PI / 2));
    const heights = new Array<number>(ground.geometry.attributes.position.count).fill(0.75);
    tool.applyHeightData(ground, heights);
    expect(TerrainHeightProvider.getHeightAt(0, 0, -1)).toBeCloseTo(0.75);
    tool.deactivate(scene);

    // P: play snapshot is a deep clone; play writes never reach the editor doc.
    const playSnapshot = cloneEditorDocument(doc);
    playSnapshot.entities[0].position = [99, 99, 99];
    expect(doc.entities[0].position).toEqual([4, 0, 1]);
    projector.sync(doc);
    expect(projector.getEntityRoot('a')!.position.toArray()).toEqual([4, 0, 1]);

    // Back in edit: undo the move -> projector returns to exact pre-move pose.
    expect(bus.undo()).toBe(true);
    projector.sync(doc);
    expect(projector.getEntityRoot('a')!.position.toArray()).toEqual([1, 0, 1]);
    expect(projector.count).toBe(2);

    TerrainHeightProvider.dispose();
    projector.disposeAll();
    expect(projector.count).toBe(0);
  });
});
