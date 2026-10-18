/**
 * HUDSystemTypes.ts
 * ╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝
 *
 * All interfaces and types formerly defined inline in HUDSystem.ts,
 * extracted so the system file is not a wall of type declarations. No
 * behaviour changes — every field, docblock and type member is identical.
 */

import type { EntityAttributeStore } from './gas/AttributeContainer';
import type { ToolbarSlot, ToolbarSystem } from './inventory/ToolbarSystem';

export interface HealthSystemAdapter {
  getHpFraction(entityId: string): number;
  getHp(entityId: string): number;
  getShield(entityId: string): number;
  getShieldFraction(entityId: string): number;
  getMaxShield(entityId: string): number;
}

export interface WeaponDefinitionAdapter {
  name?: string;
}

export interface WeaponSystemAdapter {
  getCurrentAmmo(playerId: string): number;
  getReserveAmmo(playerId: string): number;
  isReloading(playerId: string): boolean;
  getEquipped(playerId: string): string | undefined;
  getDefinition(id: string): WeaponDefinitionAdapter | undefined;
  getChargeFraction?(playerId: string): number;
}

export interface StateManagerAdapter {
  subscribe(path: string, callback: (value?: unknown) => void): () => void;
  get?(path: string): unknown;
  getRaw?(path: string): unknown;
  set?(path: string, value: unknown): void | boolean;
}

export type PlayerHUDMode = 'play' | 'editor' | 'spectator' | 'hidden' | 'loading';

export type HUDRuntimeControlKind = 'toggle' | 'number' | 'text' | 'action';

export interface HUDRuntimeControlDefinition {
  id: string;
  label: string;
  kind: HUDRuntimeControlKind;
  value?: unknown;
  min?: number;
  max?: number;
  step?: number;
  emitEvent: string;
  payload?: Record<string, unknown>;
  disabled?: boolean;
}

export interface HUDRuntimePanelDefinition {
  title: string;
  subtitle?: string;
  controls: HUDRuntimeControlDefinition[];
}

export interface HUDConfig {
  health?: HealthSystemAdapter;
  weapons?: WeaponSystemAdapter;
  attributes?: EntityAttributeStore;
  stateManager?: StateManagerAdapter;
  kernelAdapter?: any;
  satchel?: { getFillFraction: () => number; getItemCount: () => number; getCapacity: () => number };
  showDebug?: boolean;
  playerMode?: PlayerHUDMode;
  theme?: Partial<HUDTheme>;
}

export interface HUDTheme {
  healthFull: string;
  healthMid: string;
  healthLow: string;
  text: string;
  background: string;
  accent: string;
  panel: string;
  border: string;
  shadow: string;
  damageFlash: string;
  crosshair: string;
  notification: string;
  atmosphere: string;
}

export type PanelAnchor = 'topLeft' | 'topCenter' | 'topRight' | 'bottomLeft' | 'bottomRight' | 'centerTop';
