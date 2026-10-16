import { describe, expect, it, vi } from 'vitest';
// Depth, not existence: `test/client/engine/editor/` is FOUR levels below the
// repo root, so `../../../` resolved to `test/client/src/…`, which does not
// exist. All three target files were there the whole time.
import { EditorCommandHistory } from '../../../../client/src/4-runtime/editor/commands/EditorCommandHistory';
import { DeleteEntityCommand, SpawnEntityCommand, TransformEntityCommand } from '../../../../client/src/4-runtime/editor/commands/EditorEntityTransactions';
import { Entity } from '../../../../client/src/1-kernel/core/Entity';

function createHarness() {
  const entities = new Map<string, Entity>();
  const syncEntity = vi.fn();
  const selection = { setSelectedIds: vi.fn() };
  let nextId = 2;
  const entityManager = {
    getEntity: (id: string) => entities.get(id) ?? null,
    destroyEntity: (idOrEntity: string | Entity) => {
      const id = typeof idOrEntity === 'string' ? idOrEntity : idOrEntity.id;
      return entities.delete(id);
    },
    createEntityFromData: (data: any, preferredId?: string) => {
      const id = preferredId ?? `restored-${nextId++}`;
      const entity = Entity.fromJSON({ ...data, id });
      entities.set(id, entity);
      return entity;
    },
  };
  return {
    entities,
    syncEntity,
    selection,
    services: {
      entityManager,
      entityRenderer: { syncEntity },
      sceneGraph: { getParent: () => null, addChild: vi.fn() },
      selection,
    },
  };
}

describe('EditorCommandHistory', () => {
  it('restores deleted entities with components and redoes the delete', () => {
    const harness = createHarness();
    const entity = new Entity('crate-1', 'Crate');
    entity.addComponent({ name: 'collider', data: { shape: 'box', width: 2 } });
    harness.entities.set(entity.id, entity);
    const command = new DeleteEntityCommand(entity.toJSON(), harness.services);

    entityManagerDelete(harness, 'crate-1');
    expect(harness.entities.has('crate-1')).toBe(false);
    command.undo();
    expect(harness.entities.get('crate-1')?.getComponent('collider')?.data).toEqual({ shape: 'box', width: 2 });
    command.redo();
    expect(harness.entities.has('crate-1')).toBe(false);
  });

  it('undoes and redoes exact spawn transactions', () => {
    const harness = createHarness();
    const entity = new Entity('spawn-1', 'Prefab_Tree');
    entity.setPosition({ x: 3, y: 0, z: 4 });
    harness.entities.set(entity.id, entity);
    const command = new SpawnEntityCommand(entity.toJSON(), harness.services);

    command.undo();
    expect(harness.entities.has('spawn-1')).toBe(false);
    command.redo();
    expect(harness.entities.get('spawn-1')?.getPosition()).toEqual({ x: 3, y: 0, z: 4 });
  });

  it('applies multi-entity transform commands transactionally', () => {
    const harness = createHarness();
    const entity = new Entity('transform-1', 'Crate');
    harness.entities.set(entity.id, entity);
    const command = new TransformEntityCommand('Transform selection', [{
      id: entity.id,
      before: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      after: { position: { x: 4, y: 1, z: 2 }, rotation: { x: 0, y: 1, z: 0 }, scale: { x: 2, y: 2, z: 2 } },
    }], harness.services);

    command.redo();
    expect(entity.getPosition()).toEqual({ x: 4, y: 1, z: 2 });
    command.undo();
    expect(entity.getPosition()).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('uses a bounded 50-transaction history', () => {
    const history = new EditorCommandHistory(50);
    for (let index = 0; index < 55; index += 1) {
      history.record({ label: `action-${index}`, undo: vi.fn(), redo: vi.fn() });
    }
    expect(history.snapshot().undoDepth).toBe(50);
    expect(history.snapshot().nextUndoLabel).toBe('action-54');
  });
});

function entityManagerDelete(harness: ReturnType<typeof createHarness>, id: string): void {
  harness.services.entityManager.destroyEntity(id);
}
