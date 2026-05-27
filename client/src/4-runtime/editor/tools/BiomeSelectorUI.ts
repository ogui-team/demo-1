/**
 * Biome Selector UI
 * Dropdown component for selecting room biome in the editor
 * 
 * Usage:
 * ```
 * const selector = new BiomeSelectorUI(biomeSystem, wallDraftingTool);
 * containerElement.appendChild(selector.getElement());
 * ```
 */

import type { BiomeSystem, BiomeType } from './BiomeSystem';
import type { WallDraftingTool } from './WallDraftingTool';
import { gameBus } from '@engine/1-kernel/core/public-api';

export class BiomeSelectorUI {
  private readonly root: HTMLDivElement;
  private readonly select: HTMLSelectElement;
  private readonly infoPanel: HTMLDivElement;
  private readonly biomeSystem: BiomeSystem;
  private readonly wallDraftingTool: WallDraftingTool;

  constructor(biomeSystem: BiomeSystem, wallDraftingTool: WallDraftingTool) {
    this.biomeSystem = biomeSystem;
    this.wallDraftingTool = wallDraftingTool;

    // Root container
    this.root = document.createElement('div');
    this.root.style.cssText = [
      'display:flex',
      'flex-direction:column',
      'gap:8px',
      'padding:10px',
      'border:1px solid var(--suite-border)',
      'background:var(--suite-bg-1)',
      'border-radius:4px',
      'font-size:11px',
    ].join(';');

    // Label
    const label = document.createElement('label');
    label.textContent = 'Room Biome:';
    label.style.cssText = [
      'font-weight:600',
      'color:var(--suite-fg-0)',
      'text-transform:uppercase',
      'letter-spacing:0.02em',
    ].join(';');

    // Select dropdown
    this.select = document.createElement('select');
    this.select.style.cssText = [
      'padding:6px 8px',
      'border:1px solid var(--suite-border)',
      'background:var(--suite-bg-2)',
      'color:var(--suite-fg-0)',
      'font-size:11px',
      'cursor:pointer',
      'border-radius:3px',
    ].join(';');

    // Populate biome options
    const biomes = this.biomeSystem.getAvailableBiomes();
    for (const biome of biomes) {
      const option = document.createElement('option');
      option.value = biome.name;
      option.textContent = biome.label;
      if (biome.name === 'default') {
        option.selected = true;
      }
      this.select.appendChild(option);
    }

    // Listen for changes
    this.select.addEventListener('change', () => {
      const selected = this.select.value as BiomeType;
      this.wallDraftingTool.setBiomeForNextRoom(selected);
      this.updateInfoPanel(selected);
      gameBus.emit('stateMutation', {
        source: 'BiomeSelectorUI',
        path: 'editor.selectedBiome',
        changedCount: 1,
      });
    });

    // Info panel
    this.infoPanel = document.createElement('div');
    this.infoPanel.style.cssText = [
      'padding:8px',
      'background:var(--suite-bg-0)',
      'border-left:3px solid var(--suite-accent)',
      'border-radius:2px',
      'font-size:10px',
      'line-height:1.4',
      'color:var(--suite-fg-1)',
    ].join(';');

    this.root.appendChild(label);
    this.root.appendChild(this.select);
    this.root.appendChild(this.infoPanel);

    // Initialize info for default biome
    this.updateInfoPanel('default');
  }

  private updateInfoPanel(biome: BiomeType): void {
    const def = this.biomeSystem.getBiomeDefinition(biome);
    if (!def) {
      this.infoPanel.textContent = 'Biome not found';
      return;
    }

    const assets = def.assetPrefabs.length;
    const html = `
      <strong>${def.label}</strong><br/>
      ${def.description}<br/>
      <br/>
      <span style="color:var(--suite-fg-2)">Assets: ${assets} prefabs${def.ambientSound ? ' • ' + def.ambientSound : ''}</span>
    `;
    this.infoPanel.innerHTML = html;
  }

  getElement(): HTMLDivElement {
    return this.root;
  }

  /**
   * Update the selector to show current biome
   */
  setSelectedBiome(biome: BiomeType): void {
    this.select.value = biome;
    this.updateInfoPanel(biome);
  }

  /**
   * Get currently selected biome
   */
  getSelectedBiome(): BiomeType {
    return this.select.value as BiomeType;
  }

  /**
   * Destroy the UI and clean up
   */
  destroy(): void {
    this.root.remove();
  }
}
