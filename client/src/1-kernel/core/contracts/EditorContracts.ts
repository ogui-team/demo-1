// File: client/src/1-kernel/core/contracts/EditorContracts.ts
//
// Core architectural contracts for the editor milestones (M1–M24). This is the
// "authority of truth" the milestones code against — but it is deliberately
// ALIGNED to the engine's existing single sources of truth, not a parallel set:
//   - `EntityId` is the engine's `EntityID` (a string), NOT a second branded
//     number. A duplicate id type is the duplicate-mapping bug with a type
//     signature.
//   - `ICommand` is structurally the M1 `IEditorCommand<TContext, void>` (its
//     `undo(context)` is a valid narrower form), so the M1 `CommandHistory`
//     stores and replays it unchanged.
//   - `ICommandBus` is provided executable over `CommandHistory` below, so the
//     contract is real code, not a promise.
//
// Layer-0: types + one factory. No engine imports beyond the kernel itself.

import type { EntityID } from '../types';
import type { IEditorCommand } from '../editor/EditorCommand';
import { CommandHistory, type CommandHistoryOptions } from '../editor/CommandHistory';

/** The engine's entity id (string). Re-exported under the contract's name. */
export type EntityId = EntityID;

/** A content asset id. Branded-optional so plain strings stay assignable. */
declare const AssetIdBrand: unique symbol;
export type AssetId = string & { readonly [AssetIdBrand]?: 'AssetId' };

export type ComponentTypeId = number;

// ─── Command bus (M1) ───────────────────────────────────────────────────────

export interface ICommand<TContext = unknown> {
  readonly id: string;
  readonly name: string;
  readonly timestamp: number;
  execute(context: TContext): Promise<void> | void;
  undo(context: TContext): Promise<void> | void;
  redo(context: TContext): Promise<void> | void;
  merge?(incoming: ICommand<TContext>): boolean;
  byteSize(): number;
}

export interface ICommandBus {
  execute<T extends ICommand>(command: T): Promise<void>;
  undo(): Promise<boolean>;
  redo(): Promise<boolean>;
  beginBatch(name: string): void;
  commitBatch(): void;
  cancelBatch(): void;
  canUndo(): boolean;
  canRedo(): boolean;
  clearHistory(): void;
  getHistory(): ReadonlyArray<{ id: string; name: string }>;
}

let commandSeq = 0;

/** Wrap a plain effect into an `ICommand` with generated id/timestamp. */
export function defineCommand<TContext = unknown>(
  name: string,
  effect: Omit<ICommand<TContext>, 'id' | 'name' | 'timestamp'>,
): ICommand<TContext> {
  return { id: `cmd_${commandSeq++}`, name, timestamp: Date.now(), ...effect };
}

/**
 * A working `ICommandBus` over the M1 `CommandHistory`. Async `execute` is
 * awaited, then recorded (so async commands work). Batches coalesce into a
 * single undo step; `cancelBatch` reverts everything the batch applied.
 */
export function createCommandBus<TContext = unknown>(
  context: TContext,
  options: CommandHistoryOptions<TContext, void> = {},
): ICommandBus {
  const history = new CommandHistory<TContext, void>(options);
  let batchDepth = 0;
  let batchStartDepth = 0;

  const endBatch = (cancel: boolean): void => {
    if (batchDepth > 0) batchDepth -= 1;
    if (batchDepth > 0) return;
    history.endCoalesce();
    if (cancel) {
      while (history.getUndoDepth() > batchStartDepth) history.undo(context);
    }
  };

  return {
    async execute(command) {
      const data = await command.execute(context);
      // Adapt ICommand (has `name`, optional `merge`) to the IEditorCommand the
      // history stores (has `label`). The effect is already applied. Bus-level
      // batching coalesces by DEPTH (cancelBatch), not by command merge.
      const editorCmd: IEditorCommand<TContext, void> = {
        label: command.name,
        execute: () => {},
        undo: (ctx) => { command.undo(ctx); },
        redo: (ctx) => { command.redo(ctx); },
        merge: () => false,
        byteSize: () => command.byteSize(),
      };
      history.pushCompleted(editorCmd, data as void);
    },
    async undo() { return history.undo(context); },
    async redo() { return history.redo(context); },
    beginBatch(_name) {
      if (batchDepth === 0) { batchStartDepth = history.getUndoDepth(); history.beginCoalesce(); }
      batchDepth += 1;
    },
    commitBatch() { endBatch(false); },
    cancelBatch() { endBatch(true); },
    canUndo: () => history.canUndo(),
    canRedo: () => history.canRedo(),
    clearHistory: () => history.clear(),
    getHistory: () => history.getHistoryLabels().map((name, index) => ({ id: String(index), name })),
  };
}

// ─── Viewport & interaction (M2) ────────────────────────────────────────────

export type GizmoMode = 'translate' | 'rotate' | 'scale' | 'universal' | 'bounds';
export type TransformSpace = 'world' | 'local' | 'view';
export type PivotMode = 'center' | 'bottom' | 'individual' | 'cursor';

export interface IGizmoRaycastHit {
  readonly axis: 'x' | 'y' | 'z' | 'xy' | 'yz' | 'xz' | 'xyz' | 'screen';
  readonly distance: number;
  readonly worldPoint: readonly [number, number, number];
}

export interface IEditorViewport {
  readonly id: string;
  readonly cameraEntityId: EntityId;
  setMode(mode: 'perspective' | 'ortho-top' | 'ortho-front' | 'ortho-side'): void;
  setGizmoMode(mode: GizmoMode): void;
  setTransformSpace(space: TransformSpace): void;
  setPivotMode(mode: PivotMode): void;
  raycastToWorld(screenX: number, screenY: number): {
    entityId: EntityId | null;
    hitPosition: readonly [number, number, number] | null;
    hitNormal: readonly [number, number, number] | null;
  };
  frameSelection(entityIds: ReadonlyArray<EntityId>): void;
}

// ─── Assets & VFS (M4) ──────────────────────────────────────────────────────

export interface IAssetMetadata {
  readonly guid: AssetId;
  readonly uri: string;
  readonly type: 'mesh' | 'texture' | 'audio' | 'material' | 'prefab' | 'scene' | 'script';
  readonly hashBLAKE3: string;
  readonly byteLength: number;
  readonly dependencies: ReadonlyArray<AssetId>;
}

export interface IVirtualFileSystem {
  exists(path: string): Promise<boolean>;
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, content: Uint8Array): Promise<void>;
  deleteFile(path: string): Promise<void>;
  watch(glob: string, onChange: (event: 'created' | 'modified' | 'deleted', path: string) => void): () => void;
}

export interface IAssetDatabase {
  readonly vfs: IVirtualFileSystem;
  registerAsset(uri: string, data: Uint8Array): Promise<IAssetMetadata>;
  getMetadata(guid: AssetId): IAssetMetadata | null;
  loadAsset<T>(guid: AssetId): Promise<T>;
  saveAsset<T>(guid: AssetId, assetData: T): Promise<void>;
  findDependents(guid: AssetId): ReadonlyArray<AssetId>;
}

// ─── Prefab overrides (M5) ──────────────────────────────────────────────────

export interface IPrefabOverride {
  readonly targetEntityLocalId: string;
  readonly componentType: ComponentTypeId;
  readonly propertyPath: string;
  readonly value: unknown;
}

export interface IPrefabInstance {
  readonly sourceAssetId: AssetId;
  readonly rootEntityId: EntityId;
  readonly overrides: ReadonlyArray<IPrefabOverride>;
  applyOverride(override: IPrefabOverride): void;
  revertOverride(targetEntityLocalId: string, propertyPath: string): void;
  revertAll(): void;
  pushToSource(): Promise<void>;
}

// ─── Selection & outliner (M3) ──────────────────────────────────────────────

export interface ISelectionManager {
  readonly primarySelected: EntityId | null;
  readonly selectedEntities: ReadonlySet<EntityId>;
  readonly selectedAssets: ReadonlySet<AssetId>;
  setSelection(entities: ReadonlyArray<EntityId>, assets?: ReadonlyArray<AssetId>): void;
  add(entityId: EntityId): void;
  remove(entityId: EntityId): void;
  toggle(entityId: EntityId): void;
  clear(): void;
  subscribe(listener: () => void): () => void;
}

// ─── Play-in-editor (M12) ───────────────────────────────────────────────────

export type PIEState = 'stopped' | 'playing' | 'paused' | 'stepping';

export interface IPlayInEditorKernel {
  readonly state: PIEState;
  startSimulation(mode: 'play' | 'simulate'): Promise<void>;
  pauseSimulation(): void;
  resumeSimulation(): void;
  stepFrame(frames?: number): void;
  stopSimulation(): Promise<void>;
  possessEntity(entityId: EntityId): void;
  eject(): void;
}