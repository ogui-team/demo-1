// File: client/src/1-kernel/core/plugin/EditorPluginRegistry.ts
//
// Milestone 24 — public editor extension API. Registries for custom inspectors,
// asset types, toolbar actions and viewport overlays. Pure registry; the editor
// reads these to mount UI. No DOM, no three.js.

export interface InspectorDrawerRegistration {
  componentType: string;
  render: (context: unknown) => void;
}

export interface AssetTypeRegistration {
  extension: string;
  icon?: string;
  importer?: (data: Uint8Array) => unknown;
  factory?: (data: unknown) => unknown;
}

export interface ToolbarActionRegistration {
  id: string;
  icon?: string;
  tooltip?: string;
  execute: (context: unknown) => void;
}

export interface ViewportOverlayRegistration {
  id: string;
  renderPass: (context: unknown) => void;
}

export class EditorPluginRegistry {
  private readonly inspectors = new Map<string, InspectorDrawerRegistration>();
  private readonly assetTypes = new Map<string, AssetTypeRegistration>();
  private readonly toolbar = new Map<string, ToolbarActionRegistration>();
  private readonly overlays = new Map<string, ViewportOverlayRegistration>();

  registerCustomInspector(reg: InspectorDrawerRegistration): void { this.inspectors.set(reg.componentType, reg); }
  registerAssetType(reg: AssetTypeRegistration): void { this.assetTypes.set(reg.extension.toLowerCase(), reg); }
  registerToolbarAction(reg: ToolbarActionRegistration): void { this.toolbar.set(reg.id, reg); }
  registerViewportOverlay(reg: ViewportOverlayRegistration): void { this.overlays.set(reg.id, reg); }

  getInspector(componentType: string): InspectorDrawerRegistration | null { return this.inspectors.get(componentType) ?? null; }
  getAssetType(extension: string): AssetTypeRegistration | null { return this.assetTypes.get(extension.toLowerCase()) ?? null; }
  getToolbarAction(id: string): ToolbarActionRegistration | null { return this.toolbar.get(id) ?? null; }

  listInspectors(): InspectorDrawerRegistration[] { return [...this.inspectors.values()]; }
  listAssetTypes(): AssetTypeRegistration[] { return [...this.assetTypes.values()]; }
  listToolbarActions(): ToolbarActionRegistration[] { return [...this.toolbar.values()]; }
  listOverlays(): ViewportOverlayRegistration[] { return [...this.overlays.values()]; }

  clear(): void {
    this.inspectors.clear(); this.assetTypes.clear(); this.toolbar.clear(); this.overlays.clear();
  }
}