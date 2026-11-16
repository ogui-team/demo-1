/**
 * TextureLibraryPanel — gallery of all generated surface textures.
 *
 * WHY
 * ---
 * The inspector's surface texture select is a dropdown of family names — fine
 * for quick changes, but useless for discovering what each family actually
 * looks like. This panel shows a canvas preview of every surface family so
 * users can see wood vs stone vs plaster before applying.
 *
 * Clicking a swatch applies that texture to the selected entity (batched
 * component update: surfaceTexture + surfaceTextureSize + roughness/metalness
 * hints). A "Fit to selection" button auto-picks the best family by running
 * `resolveSurfaceFamily` against the selected entity's prefab id.
 *
 * The panel owns no state beyond its own DOM; all texture data comes from
 * `SurfaceTextureLibrary` (layer 2) and all entity writes go through `gameBus`
 * (layer 1), keeping this pure layer-4 UI.
 */

import * as THREE from 'three';
import { gameBus } from '@engine/1-kernel/core/public-api';
import { EditorSelectionStore } from './EditorSelectionStore';
import {
  SURFACE_TEXTURE_FAMILIES,
  type SurfaceTextureFamily,
  getSurfaceSwatch,
  getSurfaceCanvas,
  resolveSurfaceFamily,
} from '../../../2-systems/render/textures/SurfaceTextureLibrary';
import { materialVariantLibrary, type MaterialVariant } from '../../../2-systems/render/textures/MaterialVariantLibrary';

/** How big each swatch canvas is. */
const SWATCH_SIZE = 96;

interface TextureLibraryPanelOptions {
  selectionStore: EditorSelectionStore;
  /** Optional callback fired after a texture is applied. */
  onApplied?: (family: SurfaceTextureFamily) => void;
}

export class TextureLibraryPanel {
  private readonly root: HTMLDivElement;
  private readonly swatchesContainer: HTMLDivElement;
  private readonly applyBtn: HTMLButtonElement;
  private readonly autoBtn: HTMLButtonElement;
  private readonly variantSelect: HTMLSelectElement;
  private readonly destroyFns: Array<() => void> = [];
  private options: TextureLibraryPanelOptions;

  constructor(options: TextureLibraryPanelOptions) {
    this.options = options;
    this.root = document.createElement('div');
    this.root.style.cssText =
      'display:flex;flex-direction:column;gap:8px;padding:10px;background:var(--suite-bg-0);border:1px solid var(--suite-border);border-radius:4px;color:var(--suite-fg-0);font-size:11px;';

    const title = document.createElement('div');
    title.textContent = 'Texture Library';
    title.style.cssText = 'font-size:12px;font-weight:600;margin-bottom:4px;';
    this.root.appendChild(title);

    // ── Auto-fit ──────────────────────────────────────────────
    const autoRow = document.createElement('div');
    autoRow.style.cssText = 'display:flex;gap:6px;margin-bottom:6px;';
    this.autoBtn = document.createElement('button');
    this.autoBtn.type = 'button';
    this.autoBtn.textContent = 'Auto-fit to selection';
    this.autoBtn.style.cssText =
      'padding:3px 8px;font-size:10px;border:1px solid var(--suite-border);background:var(--suite-bg-0);color:var(--suite-fg-0);border-radius:3px;cursor:pointer;';
    this.autoBtn.addEventListener('click', () => this.autoFit());
    autoRow.appendChild(this.autoBtn);

    const hint = document.createElement('span');
    hint.textContent = 'Picks the best surface family for the selected entity’s prefab id.';
    hint.style.cssText = 'font-size:9px;color:var(--suite-fg-2);align-self:center;';
    autoRow.appendChild(hint);
    this.root.appendChild(autoRow);

    // ── Swatch gallery ────────────────────────────────────────
    const galleryLabel = document.createElement('div');
    galleryLabel.textContent = 'Surface families';
    galleryLabel.style.cssText = 'font-size:10px;color:var(--suite-fg-2);margin-bottom:4px;';
    this.root.appendChild(galleryLabel);

    this.swatchesContainer = document.createElement('div');
    this.swatchesContainer.style.cssText =
      'display:grid;grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:6px;max-height:340px;overflow-y:auto;border:1px solid var(--suite-border);border-radius:4px;padding:6px;background:var(--suite-bg-1);';
    this.root.appendChild(this.swatchesContainer);

    // ── Variant selector ──────────────────────────────────────
    const variantRow = document.createElement('div');
    variantRow.style.cssText = 'display:flex;gap:6px;margin-top:6px;';
    const variantLabel = document.createElement('span');
    variantLabel.textContent = 'Material variant:';
    variantLabel.style.cssText = 'font-size:10px;color:var(--suite-fg-2);';
    variantRow.appendChild(variantLabel);

    this.variantSelect = document.createElement('select');
    this.variantSelect.style.cssText = 'flex:1;height:26px;background:var(--suite-bg-0);border:1px solid var(--suite-border);color:var(--suite-fg-0);padding:0 8px;font-size:10px;';
    const noneOption = document.createElement('option');
    noneOption.value = '';
    noneOption.textContent = '— none —';
    this.variantSelect.appendChild(noneOption);
    this.refreshVariants();
    variantRow.appendChild(this.variantSelect);

    this.applyBtn = document.createElement('button');
    this.applyBtn.type = 'button';
    this.applyBtn.textContent = 'Apply variant';
    this.applyBtn.style.cssText =
      'padding:2px 8px;font-size:10px;border:1px solid var(--suite-border);background:var(--suite-bg-0);color:var(--suite-fg-0);border-radius:3px;cursor:pointer;';
    this.applyBtn.disabled = true;
    this.applyBtn.addEventListener('click', () => this.applySelectedVariant());
    variantRow.appendChild(this.applyBtn);

    this.variantSelect.addEventListener('change', () => {
      this.applyBtn.disabled = this.variantSelect.value === '';
    });
    this.root.appendChild(variantRow);

    this.renderSwatches();
    this.bindSelection();
  }

  getElement(): HTMLElement {
    return this.root;
  }

  private renderSwatches(): void {
    this.swatchesContainer.innerHTML = '';
    for (const family of SURFACE_TEXTURE_FAMILIES) {
      const card = document.createElement('div');
      card.style.cssText =
        'display:flex;flex-direction:column;align-items:center;gap:4px;padding:4px;border:1px solid var(--suite-border-soft);border-radius:4px;background:var(--suite-bg-0);cursor:pointer;';
      card.dataset.family = family;

      const canvas = document.createElement('canvas');
      canvas.width = SWATCH_SIZE;
      canvas.height = SWATCH_SIZE;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = `#${getSurfaceSwatch(family).toString(16).padStart(6, '0')}`;
        ctx.fillRect(0, 0, SWATCH_SIZE, SWATCH_SIZE);
        // Paint a small preview of the actual generated pattern.
        const preview = getSurfaceCanvas({ family, variant: undefined, size: SWATCH_SIZE });
        ctx.drawImage(preview, 0, 0, SWATCH_SIZE, SWATCH_SIZE);
      }

      const label = document.createElement('div');
      label.textContent = family.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
      label.style.cssText = 'font-size:9px;color:var(--suite-fg-1);text-align:center;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';

      card.appendChild(canvas);
      card.appendChild(label);
      card.addEventListener('click', () => this.applyFamily(family));
      this.swatchesContainer.appendChild(card);
    }
  }

  private bindSelection(): void {
    const unsub = this.options.selectionStore.subscribe((state) => {
      this.highlightSelectedFamily(state);
    });
    this.destroyFns.push(unsub);
  }

  private highlightSelectedFamily(state: { type: string; nodeId: string | null; selectedIds?: string[] }): void {
    // Remove previous highlights.
    for (const el of this.swatchesContainer.querySelectorAll<HTMLElement>('[data-family]')) {
      el.style.borderColor = 'var(--suite-border-soft)';
      el.style.background = 'var(--suite-bg-0)';
    }

    if (state.type !== 'entity' || !state.nodeId) return;

    const family = resolveSurfaceFamily(String(state.nodeId));
    for (const el of this.swatchesContainer.querySelectorAll<HTMLElement>('[data-family]')) {
      if (el.dataset.family === family) {
        el.style.borderColor = 'var(--suite-accent)';
        el.style.background = 'var(--suite-bg-1)';
        break;
      }
    }
  }

  private applyFamily(family: SurfaceTextureFamily): void {
    const store = this.options.selectionStore;
    const state = store.getState();
    if (state.type !== 'entity' || !state.nodeId) return;

    // Emit each field individually so we never wipe meshType/geometry etc.
    this.emitFieldUpdate(state.nodeId, ['surfaceTexture'], family);
    this.emitFieldUpdate(state.nodeId, ['surfaceTextureSize'], 256);
    const hints = familyRoughnessMetalness(family);
    this.emitFieldUpdate(state.nodeId, ['roughness'], hints.roughness);
    this.emitFieldUpdate(state.nodeId, ['metalness'], hints.metalness);
    this.options.onApplied?.(family);
  }

  private autoFit(): void {
    const store = this.options.selectionStore;
    const state = store.getState();
    if (state.type !== 'entity' || !state.nodeId) return;

    const family = resolveSurfaceFamily(String(state.nodeId));
    this.applyFamily(family);
  }

  private refreshVariants(): void {
    while (this.variantSelect.options.length > 1) this.variantSelect.remove(1);
    for (const variant of materialVariantLibrary.list()) {
      const option = document.createElement('option');
      option.value = variant.name;
      option.textContent = variant.label ?? variant.name;
      this.variantSelect.appendChild(option);
    }
  }

  private applySelectedVariant(): void {
    const store = this.options.selectionStore;
    const state = store.getState();
    if (state.type !== 'entity' || !state.nodeId) return;

    const name = this.variantSelect.value;
    if (!name) return;

    const variant = materialVariantLibrary.get(name);
    if (!variant) return;

    // Apply each field individually so we never wipe meshType/geometry/castShadow
    // etc. Each edit calls applyEntityMaterialSettings which re-reads the full
    // component data, so all fields stay consistent.
    if (variant.color !== undefined) {
      this.emitFieldUpdate(state.nodeId, ['color'], variant.color);
    }
    if (variant.surfaceTexture !== undefined) {
      this.emitFieldUpdate(state.nodeId, ['surfaceTexture'], variant.surfaceTexture);
    }
    if (variant.surfaceTextureSize !== undefined) {
      this.emitFieldUpdate(state.nodeId, ['surfaceTextureSize'], variant.surfaceTextureSize);
    }
    if (variant.surfaceRepeat !== undefined) {
      this.emitFieldUpdate(state.nodeId, ['surfaceRepeat'], variant.surfaceRepeat);
    }
    if (variant.roughness !== undefined) {
      this.emitFieldUpdate(state.nodeId, ['roughness'], variant.roughness);
    }
    if (variant.metalness !== undefined) {
      this.emitFieldUpdate(state.nodeId, ['metalness'], variant.metalness);
    }
    if (variant.emissive !== undefined) {
      this.emitFieldUpdate(state.nodeId, ['emissive'], variant.emissive);
    }
    if (variant.emissiveIntensity !== undefined) {
      this.emitFieldUpdate(state.nodeId, ['emissiveIntensity'], variant.emissiveIntensity);
    }
    if (variant.wireframe !== undefined) {
      this.emitFieldUpdate(state.nodeId, ['wireframe'], variant.wireframe);
    }
  }

  private emitFieldUpdate(entityId: string, path: Array<string | number>, value: unknown): void {
    gameBus.emit('EDITOR_UPDATE_COMPONENT', {
      entityId,
      componentName: 'render',
      path,
      value,
      source: 'editor_inspector',
      timestamp: Date.now(),
    });
  }

  destroy(): void {
    for (const unsub of this.destroyFns) unsub();
    this.destroyFns.length = 0;
  }
}

/** Suggested roughness/metalness per surface family. */
function familyRoughnessMetalness(family: SurfaceTextureFamily): Record<string, unknown> {
  const hints: Record<SurfaceTextureFamily, { roughness: number; metalness: number }> = {
    wood: { roughness: 0.85, metalness: 0 },
    crate: { roughness: 0.8, metalness: 0 },
    plaster: { roughness: 0.9, metalness: 0 },
    stone: { roughness: 0.9, metalness: 0.05 },
    stone_path: { roughness: 0.95, metalness: 0 },
    brick: { roughness: 0.95, metalness: 0 },
    metal: { roughness: 0.35, metalness: 0.85 },
    roof: { roughness: 0.9, metalness: 0 },
    ground: { roughness: 0.95, metalness: 0 },
    fabric: { roughness: 0.9, metalness: 0 },
    water: { roughness: 0.3, metalness: 0 },
  };
  return hints[family];
}
