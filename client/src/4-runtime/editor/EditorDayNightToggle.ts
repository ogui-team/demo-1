/**
 * EditorDayNightToggle — day/night toggle for the editor toolbar.
 *
 * Switches the scene between authored day lighting and a night sample driven by
 * the AtmosphericSkyCoordinator. The coordinator itself is injected via callbacks
 * so this module stays free of 2-systems imports (layer order law).
 *
 * Usage:
 *   const toggle = new EditorDayNightToggle({
 *     setTimeOfDay: (t) => coordinator.setTimeOfDay(t),
 *     setNightSky: (top, horizon, factor) => coordinator.setNightSky(top, horizon, factor),
 *     setFog: (density, color) => { scene.fog.density = density; scene.fog.color.set(color); },
 *     getScene: () => Engine.getEngineScene(),
 *   });
 *   toggle.mount(document.getElementById('editor-tools'));
 *
 * The toggle owns its own state; call `destroy()` to tear it down.
 */

import * as THREE from 'three';
import { editorInfo, editorLog } from './EditorLogger';

interface EditorDayNightToggleOptions {
  /** Write the time-of-day fraction (0..1) to the sky coordinator. */
  setTimeOfDay: (t: number) => void;
  /** Write night horizon/zenith colours to the sky coordinator. */
  setNightSky?: (top: THREE.Color, horizon: THREE.Color, factor: number) => void;
  /** Write fog density + colour to the scene fog. */
  setFog?: (density: number, color: number) => void;
  /** Read the live scene fog, for authored-value capture. */
  getSceneFog?: () => THREE.FogExp2 | null;
}

export class EditorDayNightToggle {
  private readonly setTimeOfDay: (t: number) => void;
  private readonly setNightSky?: (top: THREE.Color, horizon: THREE.Color, factor: number) => void;
  private readonly setFog?: (density: number, color: number) => void;
  private readonly getSceneFog?: () => THREE.FogExp2 | null;

  private readonly button: HTMLButtonElement;
  private readonly label: HTMLSpanElement;
  private enabled = false;
  private destroyed = false;

  // Captured authored values, so a day→night→day round trip restores exactly.
  private authoredFogDensity = 0;
  private authoredFogColor = 0x334444;

  constructor(options: EditorDayNightToggleOptions) {
    this.setTimeOfDay = options.setTimeOfDay;
    this.setNightSky = options.setNightSky;
    this.setFog = options.setFog;
    this.getSceneFog = options.getSceneFog;

    if (this.getSceneFog) {
      const fog = this.getSceneFog();
      if (fog instanceof THREE.FogExp2) {
        this.authoredFogDensity = fog.density;
        this.authoredFogColor = fog.color.getHex();
      }
    }

    this.button = document.createElement('button');
    this.button.type = 'button';
    this.button.style.cssText = [
      'padding:6px 10px;cursor:pointer;',
      'font-family:\'Courier New\',Courier,monospace;font-size:10px;',
      'letter-spacing:0.5px;text-transform:uppercase;',
      'background:rgba(70,110,150,0.12);color:#9dc3e8;',
      'border:1px solid rgba(70,110,150,0.45);border-radius:6px;',
      'transition:background 0.15s,border-color 0.15s,color 0.15s;',
    ].join(';');

    this.label = document.createElement('span');
    this.label.textContent = 'DAY';
    this.label.style.cssText = 'font-weight:bold;';
    this.button.appendChild(this.label);

    this.button.addEventListener('click', () => this.toggle());
    this.updateButton();
  }

  /** Mount the toggle into a container element. */
  mount(container: HTMLElement): void {
    if (this.destroyed) return;
    container.appendChild(this.button);
  }

  /** Unmount the toggle from the DOM without destroying state. */
  unmount(): void {
    if (this.destroyed) return;
    this.button.remove();
  }

  /** Toggle between day and night. */
  toggle(): void {
    if (this.destroyed) return;
    this.enabled = !this.enabled;
    this.apply();
    editorLog(`[EditorDayNightToggle] ${this.enabled ? 'NIGHT' : 'DAY'}`);
  }

  /** Force a specific state. */
  setEnabled(enabled: boolean): void {
    if (this.destroyed || this.enabled === enabled) return;
    this.enabled = enabled;
    this.apply();
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  private apply(): void {
    if (this.enabled) {
      this.setTimeOfDay(0.75); // dusk/night
      if (this.setNightSky) {
        this.setNightSky(
          new THREE.Color(0x03040a),
          new THREE.Color(0x05070e),
          1,
        );
      }
      if (this.setFog) {
        this.setFog(0.02, 0x05070e);
      }
      this.label.textContent = 'NIGHT';
      this.label.style.color = '#8fa0c8';
      this.button.style.borderColor = 'rgba(143,160,200,0.6)';
    } else {
      this.setTimeOfDay(0.5); // noon/day
      if (this.setNightSky) {
        this.setNightSky(
          new THREE.Color(0x7aaed6),
          new THREE.Color(0xb0d4e8),
          0,
        );
      }
      if (this.setFog) {
        this.setFog(this.authoredFogDensity, this.authoredFogColor);
      }
      this.label.textContent = 'DAY';
      this.label.style.color = '#9dc3e8';
      this.button.style.borderColor = 'rgba(70,110,150,0.45)';
    }
    this.updateButton();
  }

  private updateButton(): void {
    this.button.style.background = this.enabled
      ? 'rgba(143,160,200,0.15)'
      : 'rgba(70,110,150,0.12)';
    editorInfo(`[EditorDayNightToggle] ${this.enabled ? 'night' : 'day'} active`);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.button.removeEventListener('click', () => this.toggle());
    this.button.remove();
  }
}
