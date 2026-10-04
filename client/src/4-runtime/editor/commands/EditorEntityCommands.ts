// Compatibility barrel. Concrete command implementations are maintained in
// EditorEntityTransactions.ts; no lifecycle implementation belongs in this file.
export {
  DeleteEntityCommand,
  SpawnEntityCommand,
  TransformEntityCommand,
} from './EditorEntityTransactions';
export type {
  EditorCommandAction,
  EditorEntityCommandServices,
  EntityTransformRecord,
} from './EditorEntityTransactions';


