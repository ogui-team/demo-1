/**
 * WeaponPresentationSystemTypes.ts
 * ╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝
 *
 * All interfaces formerly defined inline in WeaponPresentationSystem.ts,
 * extracted so the simulation file is not a wall of type declarations. No
 * behaviour changes — every field, docblock and optional marker is identical.
 */

import * as THREE from 'three';
import type { Vector3 } from '@engine/1-kernel/core/public-api';
import { VFXMaker, VFX_PRESETS } from '../systems/rendering/VFXMaker';
import { ViewmodelSocketSystem } from './ViewmodelSocketSystem';

export interface FireEvent {
  shooterId: string;
  weaponId: string;
  origin: Vector3;
  direction: Vector3;
}

export interface HitEvent {
  shooterId: string;
  weaponId: string;
  targetId: string;
  point: Vector3;
  damage: number;
}

export interface WeaponPresentationWeaponAdapter {
  getEquipped(playerId: string): string | undefined;
  /**
   * The held weapon's smith level, for the emissive inlays.
   *
   * Optional so this system still builds against a WeaponSystem that predates
   * the plus system — without it every weapon simply renders unlit accents,
   * which is the correct look for a +0 item anyway.
   *
   * NOTE THAT OPTIONALITY IS ALSO WHY THIS FEATURE ALMOST SHIPPED DEAD: the real
   * `WeaponSystem` did not implement it for a long time, `?? 0` swallowed the
   * absence, and the whole +7/+10/+12 ladder rendered dark on every weapon with
   * no error. It exists now, but a named reader is still worth having.
   */
  getEquippedEnhancementLevel?(playerId: string): number;
  /**
   * Overwrites the held weapon's plus level, for the F12 tier preview.
   *
   * Goes through the real setter so the stat block is recomputed exactly as a
   * genuine smith would recompute it; a presentation-only override would make the
   * console lie about what a +12 weapon actually does.
   */
  setEquippedEnhancementLevel?(playerId: string, level: number): boolean;
  /**
   * Smith level of one SPECIFIC inventory instance.
   *
   * Preferred over the equipped lookup because the toolbar knows the exact item
   * in the player's hand, and two copies of the same weapon can carry different
   * plus levels.
   */
  getEnhancementLevelForInstance?(playerId: string, instanceId: string): number | undefined;
  /**
   * Whether an instance is a branded relic. Separate from the level because a
   * +12 relic and a +12 clean weapon report the same number and must not look
   * the same.
   */
  isInstanceCorrupted?(playerId: string, instanceId: string): boolean | undefined;
  /**
   * The held weapon's draw progress, 0..1. Non-charge weapons report 0.
   *
   * Optional for the same reason as the enhancement readers, and `?? 0` here
   * costs only the draw pose: without it the bow sits at rest and fires
   * correctly, it just never pulls back. The REAL WeaponSystem implements it.
   */
  getChargeFraction?(playerId: string): number;
}

/**
 * The slice of ToolbarSystem the view model needs.
 *
 * The active slot is the only source of truth for what the player is HOLDING,
 * which includes items that are not weapons at all: the physgun in slot 0 has no
 * entry in the weapon system, so the combat layer cannot report it. Reading the
 * slot is what decouples the view model from whether the grab physics is wired
 * up yet.
 */
export interface WeaponPresentationToolbarPort {
  getActiveSlot(): { itemId: string | null; instanceId: string | null } | undefined;
}

export interface PlayerModelGroupLookup {
  getGroup(playerId: string): THREE.Group | null | undefined;
}

export interface WeaponPresentationConfig {
  /**
   * The tracer pool's parent. An `Object3D` rather than a `Scene` because this
   * is only ever a parent for `add`/`remove` — and what it must be able to be
   * is the `entityRoot` group, which is the thing the floating origin
   * translates. The bootstrap hands over the `entityRoot` GROUP when one
   * exists — the only thing ever asked of it is `add`/`remove`.
   */
  scene: THREE.Object3D;
  /**
   * Resolves the LIVE parent for tracers and the torch light.
   *
   * The boot-time `entityRoot` reference is detached by `replaceSceneRoot` on
   * every editor↔play transition; the mounted clone keeps the name. Without
   * this, every tracer spawned after a transition is added to a group that is
   * no longer in the scene graph — the same shape as the 2026-10-29 rebind.
   * Omit only in tests that never swap roots.
   */
  resolveParent?: () => THREE.Object3D;
  getCamera: () => THREE.Camera | null;
  getLocalPlayerId: () => string | null;
  weaponSystem: WeaponPresentationWeaponAdapter;
  playerModels: PlayerModelGroupLookup;
  vfxMaker: VFXMaker;
  /** Optional: without a toolbar the system falls back to the combat layer. */
  getToolbarSystem?: () => WeaponPresentationToolbarPort | null;
  /**
   * Optional: the ViewmodelSocketSystem for socket-based first-person item
   * attachment. When provided, equipped weapons are mounted to sockets on the
   * rig instead of being parented directly to `viewModelRoot`.
   */
  getSocketSystem?: () => ViewmodelSocketSystem | null;
  /**
   * Optional: the rig group that socket nodes attach to. For first-person
   * viewmodels this is `viewModelRoot` (camera-synced), so socketed weapons
   * follow the camera through the rig's world matrix.
   */
  getSocketRig?: () => THREE.Group | null;
}

export interface ActiveTracer {
  mesh: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>;
  age: number;
  lifetime: number;
}

/**
 * Per-weapon FEEL, not per-weapon art.
 *
 * Everything the viewmodel does on its own — how hard it kicks, which way it
 * kicks, how fast it settles, how much it lags a camera turn, how much it bobs
 * while walking — lives here rather than in the update loop.
 *
 * That split is the point. The loop used to carry four hardcoded multipliers
 * (`recoil * 0.04 / 0.08 / 0.14 / 0.08`) and a hardcoded `dt * 14` recovery,
 * which meant a shotgun and a sniper rifle moved the gun identically: same
 * axes, same settle speed. Per-axis values are what make a revolver kick
 * sharply up and a shotgun push back into the shoulder.
 */
export interface WeaponVisualProfile {
  tracerLength: number;
  tracerColor: number;
  tracerLifetime: number;
  flashPreset: keyof typeof VFX_PRESETS;
  impactPreset: keyof typeof VFX_PRESETS;
  tracerStyle: 'beam' | 'none';
  /** Scalar magnitude of one shot's kick. Feeds every axis below. */
  recoilKick: number;
  /** Muzzle rise in radians per unit of `recoilKick`. */
  recoilPitch: number;
  /** Sideways twist in radians per unit. */
  recoilYaw: number;
  /** Barrel roll in radians per unit. */
  recoilRoll: number;
  /** Backward push along the view axis, in metres per unit. */
  recoilPush: number;
  /** Settle rate, in 1/s. High = the gun returns to rest almost immediately. */
  recoilRecovery: number;
  /**
   * Whether a shot spawns a muzzle flash.
   *
   * A blade that throws `bulletImpactSpark` out of its tip on every swing looks
   * like a misfire, so melee carries `false` and shows the tracer trail instead.
   * Defaults to true for everything that fires.
   */
  muzzleFlash?: boolean;
  /**
   * How far the gun lags a camera turn, in metres per radian. A heavy weapon
   * lags more; a fast SMG barely moves.
   */
  swayIntensity: number;
  /** Walk-cycle bob amplitude, in metres. */
  bobIntensity: number;
  bodyColor: number;
  gripColor: number;
  accentColor: number;
  /**
   * Hand-fit nudge, NOT a shape factor.
   *
   * The silhouettes bake their own real-world dimensions now, so this only
   * trims how a weapon sits in the hand. The old values (Z up to 1.28) were
   * stretching a shared pistol into a shotgun and are all normalised now.
   */
  scale: [number, number, number];
  offset: [number, number, number];
  rotation: [number, number, number];
}
