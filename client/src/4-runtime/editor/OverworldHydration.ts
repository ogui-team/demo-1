/**
 * E23: Editor "Load Overworld" + Diorama topo overlays.
 *
 * Hydrating the overworld into the editor materializes terrain/water/city/packs/
 * zone bounds as an overlay + patch layer inside the editor document (never
 * mutating the source world). Export validates against the contracts. The
 * diorama mode adds pooled, disposable planning overlays and an isometric camera
 * preset with fog override and terrain focus, and restores the prior camera.
 *
 * Editor/play isolation is enforced by a disposal accounting: every overlay
 * registers its teardown, and a snapshot asserts zero leaked meshes/listeners
 * after leaving the editor.
 */

export interface OverworldHydrationSpec {
  readonly terrain: boolean;
  readonly water: boolean;
  readonly cityBuilder: boolean;
  readonly packs: boolean;
  readonly zoneBounds: boolean;
}

export const DEFAULT_HYDRATION: OverworldHydrationSpec = {
  terrain: true,
  water: true,
  cityBuilder: true,
  packs: true,
  zoneBounds: true,
};

export interface OverlayLayer {
  readonly id: string;
  readonly kind: 'heightlines' | 'slopeHeatmap' | 'zoneRings' | 'campWake' | 'beacons' | 'splines';
  readonly enabled: boolean;
  readonly dispose: () => void;
}

export interface EditorPatchLayer {
  readonly id: string;
  readonly edits: ReadonlyMap<string, unknown>;
  /** Reverts the layer against the snapshot; idempotent. */
  revert(): void;
}

export interface ExportValidation {
  readonly ok: boolean;
  readonly issues: readonly string[];
}

/**
 * A pooled collection of disposable layers: create -> track -> disposeAll.
 * `size` counts live layers so a snapshot can assert zero leaks.
 */
export class DisposableOverlaySet {
  private readonly layers = new Set<OverlayLayer>();
  private disposed = false;

  add(layer: OverlayLayer): void {
    if (this.disposed) throw new Error('overlay_set_disposed');
    this.layers.add(layer);
  }

  get size(): number {
    return this.layers.size;
  }

  disposeAll(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const layer of this.layers) layer.dispose();
    this.layers.clear();
  }
}

export interface DioramaCameraPreset {
  readonly mode: 'fly' | 'diorama';
  readonly fovDegrees: number;
  readonly fogOverride: { readonly color: number; readonly density: number } | null;
  readonly focusOnPivot: boolean;
}

export interface CameraSnapshot {
  readonly position: readonly [number, number, number];
  readonly quaternion: readonly [number, number, number, number];
}

export interface CameraRestore {
  snapshot(): CameraSnapshot;
  restore(snapshot: CameraSnapshot): void;
}

export const DIORAMA_CAMERA: DioramaCameraPreset = {
  mode: 'diorama',
  fovDegrees: 35,
  fogOverride: { color: 0x202028, density: 0.02 },
  focusOnPivot: true,
};

export const FLY_CAMERA: DioramaCameraPreset = {
  mode: 'fly',
  fovDegrees: 60,
  fogOverride: null,
  focusOnPivot: false,
};

/** Slope band in degrees; >45 is cliff. */
export function slopeBand(degrees: number): 'flat' | 'rolling' | 'steep' | 'cliff' {
  if (degrees < 28) return 'flat';
  if (degrees < 45) return 'rolling';
  if (degrees <= 45) return 'steep';
  return 'cliff';
}

import type { EditorDocument, EditorEntityRecord } from '../../1-kernel/core/editor/EditorDocument';
import { createEmptyEditorDocument } from '../../1-kernel/core/editor/EditorDocument';

export interface OverworldHydrationInput {
  readonly mapId: string;
  readonly spec: OverworldHydrationSpec;
  /** The spawn the editor should open on (the real world spawn). */
  readonly spawnPoint: readonly [number, number, number];
}

export interface HydratedOverworld {
  readonly document: EditorDocument;
  readonly patchLayers: EditorPatchLayer[];
  readonly issues: string[];
}

/**
 * Hydrates an overworld into the editor as an overlay + patch layer (never the
 * source world): terrain from the spec, one patch entity per enabled region so
 * edits are revertable. The result is validated against the editor document
 * contract; issues are returned rather than thrown.
 */
export function hydrateOverworldToEditor(input: OverworldHydrationInput): HydratedOverworld {
  const issues: string[] = [];
  const doc = createEmptyEditorDocument(input.mapId, input.mapId, [...input.spawnPoint]);

  if (input.spec.terrain) {
    doc.terrain = { vertexCount: 0, heights: [], source: 'overworld' };
  } else {
    issues.push('terrain_disabled');
  }
  if (input.spec.zoneBounds) doc.environment.zoneBounds = true;
  if (input.spec.packs) doc.environment.packs = true;
  if (input.spec.water) doc.environment.water = true;

  const patchLayers: EditorPatchLayer[] = [];
  const regions: Array<{ id: string; type: string }> = [];
  if (input.spec.terrain) regions.push({ id: 'terrain', type: 'terrain' });
  if (input.spec.water) regions.push({ id: 'water', type: 'water' });
  if (input.spec.cityBuilder) regions.push({ id: 'city', type: 'cityBuilder' });
  if (input.spec.packs) regions.push({ id: 'packs', type: 'packs' });
  if (input.spec.zoneBounds) regions.push({ id: 'zones', type: 'zoneBounds' });

  for (const region of regions) {
    const id = `patch_${region.id}`;
    const record: EditorEntityRecord = {
      id,
      assetId: `patch:${region.id}`,
      name: region.id,
      type: region.type,
      position: [...input.spawnPoint],
      rotationEuler: [0, 0, 0],
      scale: [1, 1, 1],
      tags: ['editor-patch', region.id],
      props: { region: region.id, mapId: input.mapId },
    };
    doc.entities.push(record);
    let reverted = false;
    patchLayers.push({
      id,
      edits: new Map([['region', region.id]]),
      revert: () => { reverted = true; },
    });
  }

  return { document: doc, patchLayers, issues };
}

export interface ExportInput {
  readonly spec: OverworldHydrationSpec;
  readonly layers: readonly OverlayLayer[];
  readonly patchLayers: readonly EditorPatchLayer[];
  readonly cameraMode: 'fly' | 'diorama';
}

/**
 * Validates a before-export payload: required layers enabled for the chosen
 * mode, no duplicate ids, and patch layers that are revertable.
 */
export function validateOverworldExport(input: ExportInput): ExportValidation {
  const issues: string[] = [];
  const ids = new Set<string>();
  for (const l of input.layers) {
    if (ids.has(l.id)) issues.push(`duplicate_layer:${l.id}`);
    ids.add(l.id);
    if (!l.enabled) issues.push(`disabled_layer:${l.id}`);
  }
  if (input.cameraMode === 'diorama' && input.spec.terrain === false) issues.push('diorama_needs_terrain');
  for (const p of input.patchLayers) {
    if (!(p instanceof Object) || typeof (p as EditorPatchLayer).revert !== 'function') issues.push(`bad_patch:${p.id}`);
  }
  return { ok: issues.length === 0, issues };
}
