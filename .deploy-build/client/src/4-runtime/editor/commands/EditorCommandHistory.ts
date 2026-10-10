import { UndoRedoSystem, type UndoRedoAction } from '@engine/1-kernel/core/public-api';

/**
 * Transactional editor history. A completed transaction is recorded only after
 * its effect is visible, keeping redo invalidation and memory bounds explicit.
 */
export class EditorCommandHistory extends UndoRedoSystem {
  constructor(maxDepth = 50) {
    super(Math.max(1, maxDepth));
  }

  record(action: UndoRedoAction): void {
    this.pushCompletedAction(action);
  }

  commit(action: UndoRedoAction): void {
    this.execute(action);
  }
}
