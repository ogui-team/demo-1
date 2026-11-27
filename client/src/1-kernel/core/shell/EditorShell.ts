// File: client/src/1-kernel/core/shell/EditorShell.ts
//
// UI shell mount (M24 / M6) — the headless view-model a DOM layer binds to.
// Composes the plugin registry (custom inspectors, toolbar, overlays), the
// schema inspector (fields for the current selection), and the dock layout into
// one mountable model. Pure: no DOM, no three.js — the DOM adapter renders it.

import type { FieldSchema } from '../editor/SchemaInspector';
import { buildSchema, commonSchema } from '../editor/SchemaInspector';
import type { ComponentMeta } from '../editor/SchemaInspector';
import { EditorPluginRegistry } from '../plugin/EditorPluginRegistry';
import type { DockNode } from './DockLayout';
import { WORKSPACE_PRESETS } from './DockLayout';

export interface ShellSelection {
  entityId: string;
  /** Component metadata for the selected entity's components. */
  components: ComponentMeta[];
}

export class EditorShell {
  private dock: DockNode;

  constructor(
    private readonly registry: EditorPluginRegistry = new EditorPluginRegistry(),
    workspace = 'level',
  ) {
    this.dock = WORKSPACE_PRESETS[workspace] ?? WORKSPACE_PRESETS.level!;
  }

  /** Toolbar actions available to the shell chrome. */
  toolbar() { return this.registry.listToolbarActions(); }
  overlays() { return this.registry.listOverlays(); }

  /** Fields to render for the current selection (intersection across components). */
  inspectorFields(selection: ShellSelection | null): FieldSchema[] {
    if (!selection || selection.components.length === 0) return [];
    if (selection.components.length === 1) return buildSchema(selection.components[0]!);
    return commonSchema(selection.components);
  }

  /** A registered custom drawer for a component type, if any. */
  customDrawer(componentType: string) { return this.registry.getInspector(componentType); }

  get layout(): DockNode { return this.dock; }
  setLayout(node: DockNode): void { this.dock = node; }
}