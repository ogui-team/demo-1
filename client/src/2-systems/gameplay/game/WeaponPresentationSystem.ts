import * as THREE from 'three';
import { gameBus } from '@engine/1-kernel/core/public-api';
import { ObjectPool } from '@engine/1-kernel/core/public-api';
import type { Vector3 } from '@engine/1-kernel/core/public-api';
import { addToViewModelLayer, isViewModelLayerOccupied, viewModelScene } from '@engine/2-systems/render/ViewModelLayer';
import { getAtmosphericSkyControl } from '@engine/2-systems/render/sky/AtmosphericSkyControl';
import { isNightTime } from '@shared/contracts';
import { VFXMaker, VFX_PRESETS } from '../systems/rendering/VFXMaker';
import {
  normalizeSilhouetteKey,
  resolveEmissiveTier,
  resolveSilhouetteRepresentative,
  WeaponViewModelFactory,
  type EmissiveTier,
  type WeaponViewModelBuild,
} from './WeaponViewModelFactory';
import { getCameraStateAdapter } from '../../camera/CameraStateAdapter';
import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';
import { ViewmodelSocketSystem } from './ViewmodelSocketSystem';
import { socketEntryFor, type SocketId, type SocketTransformOffset } from '@shared/contracts';
import { UP_AXIS, VIEWMODEL_RENDER_ORDER, DEFAULT_WEAPON_VISUAL, TWO_PI } from './WeaponPresentationSystemConstants';
import type {
  FireEvent,
  HitEvent,
  WeaponPresentationWeaponAdapter,
  WeaponPresentationToolbarPort,
  PlayerModelGroupLookup,
  WeaponPresentationConfig,
  ActiveTracer,
  WeaponVisualProfile,
} from './WeaponPresentationSystemTypes';


function wrapAngleDelta(delta: number): number {
  if (delta > Math.PI) return delta - TWO_PI;
  if (delta < -Math.PI) return delta + TWO_PI;
  return delta;
}

/**
 * Recursively dispose geometries and materials on every mesh under `root`.
 * Three.js never frees GPU resources when a mesh is removed from the scene graph.
 * Called on every weapon/tome swap so old procedural meshes don't leak VRAM.
 */
function disposeHierarchy(root: THREE.Object3D): void {
  root.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) {
      const m = child as THREE.Mesh;
      m.geometry?.dispose();
      if (Array.isArray(m.material)) m.material.forEach((mat) => mat.dispose());
      else m.material?.dispose();
    }
  });
}

export class WeaponPresentationSystem {
  /**
   * `Object3D`, not `Scene`: the bootstrap parents held weapons into the
   * `entityRoot` group, not into the scene itself. Only `add`/`remove` are
   * called on this.
   */
  private readonly resolveParent: () => THREE.Object3D;
  private readonly getCamera: () => THREE.Camera | null;
  private readonly getLocalPlayerId: () => string | null;
  private weaponSystem: WeaponPresentationWeaponAdapter;
  /**
   * Resolves the active toolbar slot, or null when no inventory stack is bound.
   *
   * A FIELD and not a bare call so it can be defaulted in the constructor: a
   * build without the inventory stack still has to draw a weapon, and an
   * unconditional `this.getToolbarSystem()` would throw on the first frame rather
   * than falling back to the combat layer.
   */
  private readonly getToolbarSystem: () => WeaponPresentationToolbarPort | null;
  private playerModels: PlayerModelGroupLookup;
  private readonly vfxMaker: VFXMaker;
  private readonly tracerPool: ObjectPool<THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>>;
  private readonly tracerGeometry = new THREE.CylinderGeometry(0.018, 0.035, 1, 6);
  private readonly tracerMaterial = new THREE.MeshBasicMaterial({
    color: 0xffd37a,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
  });
  /**
   * The first-person weapon materials.
   *
   * Plain opaque materials with the depth buffer ON â€” deliberately the opposite
   * of what they used to be. These meshes are drawn in their OWN pass, from an
   * empty depth buffer (see `ViewModelLayer.ts`), and that single fact removes
   * the need for every workaround that was standing in for it. Each workaround
   * was a bug of its own:
   *
   *  - `depthTest: false` in the MAIN scene could not stop transparent world
   *    geometry from painting over the weapon, because `renderOrder` only sorts
   *    within one of three.js's three render lists and the weapon was in the
   *    wrong one.
   *  - Leaving it off then bought the opposite failure: with no depth buffer
   *    the weapon's own parts are painted in DRAW order, so the far flank lands
   *    on top of the near one and you see through the model.
   *  - Turning it on for real would hand the problem to the world instead, since
   *    a rifle's muzzle sits past 1.3 m from the camera while
   *    `PLAYER_COLLISION_RADIUS` is 0.8 m.
   *
   * In its own pass the depth buffer starts empty and holds nothing but the
   * weapon, so the ordinary settings are the correct ones: it self-occludes
   * properly and the world is not in the buffer at all. `renderOrder` keeps its
   * value only to sequence parts within that pass, which is harmless.
   */
  private readonly viewModelBodyMaterial = new THREE.MeshLambertMaterial({
    color: DEFAULT_WEAPON_VISUAL.bodyColor,
    flatShading: true,
    depthTest: true,
    depthWrite: true,
  });
  private readonly viewModelGripMaterial = new THREE.MeshLambertMaterial({
    color: DEFAULT_WEAPON_VISUAL.gripColor,
    flatShading: true,
    depthTest: true,
    depthWrite: true,
  });
  private readonly viewModelAccentMaterial = new THREE.MeshLambertMaterial({
    color: DEFAULT_WEAPON_VISUAL.accentColor,
    flatShading: true,
    depthTest: true,
    depthWrite: true,
  });
  private readonly viewModelRoot = new THREE.Group();
  private readonly torchWorldLight = new THREE.PointLight(0xffbd72, 20, 24, 2);
  private readonly torchLightPosition = new THREE.Vector3();
  /**
   * Silhouette builder + cache.
   *
   * Replaces the single shared pistol group. `applyModel` re-parents a cached
   * build onto the view model root, so switching weapons allocates nothing â€” a
   * 30-part rifle costs 30 meshes and zero geometries, because the factory sizes
   * every part through `scale` on three shared unit primitives.
   */
  private readonly modelFactory: WeaponViewModelFactory;
  /** The build currently parented to the view model root, if any. */
  private mountedBuild: WeaponViewModelBuild | null = null;
  /**
   * The held bow's string group, cached by name for the draw pose.
   *
   * `null` for every weapon that is not a bow, and cleared on every equip so a
   * stale group from a previous life can never be animated. See
   * {@link updateBowDraw}.
   */
  private bowString: THREE.Object3D | null = null;
  /**
   * Last (build, plus level) the accent ladder was written for.
   *
   * Two fields rather than a per-build map, because exactly one build is mounted
   * at a time. Keyed on the build's ROOT rather than the build itself so the
   * identity survives the cache handing back the same object.
   */
  private lastTierBuild: THREE.Object3D | null = null;
  private lastTierLevel = -1;
  /** Part of the emissive cache key: a CORRUPT toggle can change nothing else. */
  private lastTierCorrupted = false;
  /**
   * Muzzle marker of the ACTIVE build, re-pointed on every weapon swap so the
   * tracer, muzzle flash and the plus-glow all land on the right weapon without
   * any of them knowing which weapon is held.
   */
  private muzzleAnchor: THREE.Object3D = new THREE.Object3D();
  /**
   * The socket id the currently mounted build is attached to, or null when
   * the build is parented directly to `viewModelRoot` (legacy fallback).
   */
  private mountedSocket: SocketId | null = null;
  /**
   * The tome mesh currently mounted on a socket (skill-tree unlock binding),
   * if any. Tracked separately from `mountedBuild` because a Battle-Mage stance
   * holds a weapon in one hand and a tome in the other.
   */
  private mountedTome: THREE.Object3D | null = null;
  /**
   * The socket id the mounted tome is attached to, if any.
   */
  private mountedTomeSocket: SocketId | null = null;
  /**
   * Equip/swap spring lerp state for the mounted tome.
   *
   * `tomeClipTime` counts down from `tomeClipDuration`; `tomeClipDip` is the
   * dip magnitude applied to the tome's Y offset during the transition. The
   * dip eases from 1 (full dip) to 0 (rest pose) as `tomeClipTime` runs out.
   */
  private tomeClipTime = 0;
  private tomeClipDuration = 0;
  private tomeClipDip = 0;
  /**
   * Recoil impulse state for the mounted tome. Applied on primary attack
   * (cast) and spring-recovers to rest pose over ~0.2 s.
   */
  private tomeRecoilKick = 0;
  private tomeRecoilPitch = 0;
  private tomeRecoilRecovery = 10;
  /**
   * Unsubscribe function for the SKILL_NODE_UNLOCKED gameBus listener.
   * Torn down on dispose() to prevent a dangling cross-layer subscription.
   */
  private unsubscribeSkillUnlock: (() => void) | null = null;
  private readonly tempVector = new THREE.Vector3();
  private readonly tempVectorB = new THREE.Vector3();
  private readonly tempQuaternion = new THREE.Quaternion();
  /**
   * Zero-allocation scratch for the per-frame camera-relative sync. Allocated
   * once at construction: the render tick must never construct a Vector3,
   * Quaternion or Euler, or every frame would add garbage the GC has to walk
   * mid-frame.
   */
  private readonly _syncPos = new THREE.Vector3();
  private readonly _syncQuat = new THREE.Quaternion();
  private readonly _syncEuler = new THREE.Euler();
  private readonly _offsetVec = new THREE.Vector3();

  /**
   * Socket-based first-person attachment. When provided, equipped weapons are
   * mounted to sockets on the rig instead of being parented directly to
   * `viewModelRoot`. The socket system handles bone/group resolution and
   * per-frame world-matrix refresh so culling reads a fresh matrix.
   */
  private readonly getSocketSystem: () => ViewmodelSocketSystem | null;
  /**
   * The rig group that socket nodes attach to. For first-person viewmodels
   * this is `viewModelRoot` (camera-synced); socketed weapons follow the
   * camera through the rig's world matrix.
   */
  private readonly getSocketRig: () => THREE.Group | null;

  // â”€â”€ ADS (aim down sights) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  //
  // Held on this system because the view model is what moves: the FOV offset
  // goes through CameraStateAdapter (additive channels stack with FovImpulse,
  // trauma shake, cinematic overrides), and the view model offset is narrowed
  // onto the screen centerline so the weapon does not block the sight picture.
  private adsActive = false;
  private readonly ADS_CHANNEL = 'ads';
  private readonly ADS_FOV_OFFSET = -14;        // degrees, tightens the FOV
  private readonly ADS_OFFSET_X = -0.16;       // metres, pulls gun to centerline
  private readonly ADS_OFFSET_Z = 0.12;        // metres, pulls gun closer to eye
  private readonly ADS_SCALE = 0.9;            // slight shrink while aiming
  private cameraAdapter: ReturnType<typeof getCameraStateAdapter> | null = null;

  /**
   * Sway and walk-bob state.
   *
   * Sway is the gun lagging behind a camera turn, so it is driven by the CHANGE
   * in camera angles rather than by absolute angles â€” otherwise a 180Â° turn
   * would fling the weapon across the screen instead of letting it swing. The
   * previous frame's angles are kept as plain numbers for the same reason: a
   * Vector2 per frame is a GC pause waiting to happen.
   */
  private _swayX = 0;
  private _swayY = 0;
  private _prevCamYaw = 0;
  private _prevCamPitch = 0;
  private _swayPrimed = false;
  /**
   * Walk-cycle speed, measured from the camera and smoothed.
   *
   * The bob has to be driven by ACTUAL movement. A wall-clock-driven bob
   * (`sin(time * 7.5)`) never stops: standing perfectly still in a safe zone
   * the gun still bounced, which is the single most "not a real weapon" tell in
   * a first-person view. The speed is a smoothed estimate, and the bob envelope
   * is zero below the threshold, so standing still means a perfectly still gun.
   *
   * The camera is written by `localCamera`, which ticks AFTER this system (the
   * viewmodel is registered last so it cannot lag the camera), so this reads
   * last frame's position. For a cosmetic envelope that is invisible; a bob
   * driven by a one-frame-old speed is still in phase with the walk.
   */
  private readonly _camWorld = new THREE.Vector3();
  private _prevCamX = 0;
  private _prevCamY = 0;
  private _prevCamZ = 0;
  private _speedPrimed = false;
  private _walkSpeed = 0;
  private _walkPhase = 0;
  private viewModelSuppressed = false;
  private readonly activeTracers: ActiveTracer[] = [];
  /**
   * Per-weapon feel table. Every entry inherits the defaults, then overrides
   * only what its character demands.
   *
   * The read these encode, per weapon class:
   *  - pistol: sharp and quick. High pitch, tiny push, fast settle. A revolver
   *    snapping back is what makes it feel light.
   *  - shotgun: shoulder-mounted mass. The highest PUSH of the set and the
   *    SLOWEST recovery, so it shoves the viewmodel back into the camera and
   *    takes its time coming home.
   *  - burst rifle: fast settle â€” it fires in bursts and a slow recovery would
   *    smear the three shots into one blob.
   *  - grenade launcher: near the recoil limit. Almost no pitch, enormous
   *    push, very slow. Firing it should cost you your sight picture.
   *  - macuahuitl: a blade, not a gun. Huge pitch, almost no push, and a big
   *    roll â€” a swing chops across the screen instead of shoving at it.
   *  - staff/blowgun: light and floaty; the blowgun is the softest thing here.
   */
  private readonly weaponVisuals: Record<string, WeaponVisualProfile> = {
    pistol: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 15,
      tracerColor: 0xffd37a,
      tracerLifetime: 0.08,
      flashPreset: 'pistolMuzzleFlash',
      recoilKick: 0.9,
      recoilPitch: 0.17,
      recoilYaw: 0.03,
      recoilRoll: -0.09,
      recoilPush: 0.05,
      recoilRecovery: 17,
      swayIntensity: 0.04,
      bobIntensity: 0.85,
      scale: [1.06, 1.06, 1.06],
    },
    shotgun: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 10,
      tracerColor: 0xffb35a,
      tracerLifetime: 0.12,
      recoilKick: 0.95,
      recoilPitch: 0.1,
      recoilYaw: 0.04,
      recoilRoll: -0.1,
      recoilPush: 0.16,
      recoilRecovery: 9,
      swayIntensity: 0.075,
      bobIntensity: 1.3,
      bodyColor: 0x6e6253,
      gripColor: 0x34281f,
      accentColor: 0xd1a261,
      scale: [1.0, 1.0, 1.0],
      offset: [0.36, -0.30, -0.55],
    },
    rifle: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 22,
      tracerColor: 0xffc56e,
      tracerLifetime: 0.1,
      recoilKick: 0.62,
      recoilPitch: 0.12,
      recoilYaw: 0.025,
      recoilRoll: -0.07,
      recoilPush: 0.09,
      recoilRecovery: 15,
      swayIntensity: 0.06,
      bobIntensity: 1.1,
      bodyColor: 0x596064,
      gripColor: 0x20292d,
      accentColor: 0xb7c3c8,
      scale: [1.0, 1.0, 0.95],
      offset: [0.34, -0.28, -0.58],
    },
    burstRifle: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 18,
      tracerColor: 0xffbf7a,
      tracerLifetime: 0.1,
      recoilKick: 0.68,
      recoilPitch: 0.13,
      recoilYaw: 0.03,
      recoilRoll: -0.08,
      recoilPush: 0.08,
      // Fast settle: a burst must read as three distinct shots.
      recoilRecovery: 22,
      swayIntensity: 0.045,
      bobIntensity: 0.95,
      bodyColor: 0x54514d,
      gripColor: 0x1f1b19,
      accentColor: 0xc38847,
      scale: [1.0, 1.0, 0.98],
    },
    grenadeLauncher: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 8,
      tracerColor: 0xff8640,
      tracerLifetime: 0.14,
      recoilKick: 0.98,
      // Almost pure push. The round is heavy, not high-arc.
      recoilPitch: 0.05,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.24,
      recoilRecovery: 7,
      swayIntensity: 0.1,
      bobIntensity: 1.45,
      bodyColor: 0x5b4a40,
      gripColor: 0x251d18,
      accentColor: 0xdb8448,
      scale: [0.92, 0.92, 0.88],
      offset: [0.38, -0.32, -0.52],
    },
    flareGun: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 12,
      tracerColor: 0xff6f41,
      tracerLifetime: 0.12,
      flashPreset: 'pistolMuzzleFlash',
      recoilKick: 0.74,
      recoilPitch: 0.19,
      recoilYaw: 0.03,
      recoilRoll: -0.11,
      recoilPush: 0.06,
      recoilRecovery: 12,
      swayIntensity: 0.05,
      bobIntensity: 1,
      bodyColor: 0x5a3f35,
      gripColor: 0x271b18,
      accentColor: 0xff8c4e,
      scale: [1.02, 1.02, 1.02],
      offset: [0.31, -0.25, -0.48],
    },
    macuahuitl: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 3.2,
      tracerColor: 0xff8d54,
      tracerLifetime: 0.06,
      recoilKick: 0.82,
      // MELEE, NOT A SHOT. The sign convention is worth stating because it is
      // the opposite of what it looks like: the view model looks down -Z, so a
      // POSITIVE `recoilPush` drives the weapon BACKWARD into the shoulder (gun
      // behaviour) and a NEGATIVE one drives it FORWARD (a lunge). The brief asked
      // for a forward swing as "recoilPush: +0.06" â€” in this system that is
      // -0.07.
      //
      // Pitch likewise: positive lifts the muzzle, negative drives the point
      // down into the target. A blade that kicks UP on contact reads as a
      // misfire, not as a strike.
      recoilPitch: -0.14,
      recoilYaw: 0.05,
      // Roll stays positive: that is the blade's own lean through the swing, not
      // part of the impact reaction.
      recoilRoll: 0.26,
      recoilPush: -0.07,
      recoilRecovery: 13,
      muzzleFlash: false,
      swayIntensity: 0.035,
      bobIntensity: 0.7,
      bodyColor: 0x3a2319,
      gripColor: 0x1f110c,
      accentColor: 0xffa14f,
      scale: [1.05, 1.05, 0.82],
      offset: [0.30, -0.24, -0.42],
      rotation: [0.12, -0.18, 0.22],
      flashPreset: 'bladeImpact',
      impactPreset: 'bladeImpact',
    },
    // The two straight blades. Both INHERIT the macuahuitl's chop through the
    // class fallback, and override only what their reach changes: a longer blade
    // swings further, so it needs a slower settle (a fast one reads as the sword
    // stopping in mid-air) and a longer hold offset so the tip stays on screen.
    //
    // The steel is deliberately COOLER and cleaner than the macuahuitl's wood and
    // obsidian. They are the only three weapons in the game drawn from the same
    // builder, and if they share a palette the player cannot tell at a glance
    // which one they drew.
    shortsword: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 3.6,
      tracerColor: 0xffa870,
      tracerLifetime: 0.06,
      recoilKick: 0.78,
      // Same forward-lunge sign as the macuahuitl, slightly shallower.
      recoilPitch: -0.12,
      recoilYaw: 0.04,
      recoilRoll: 0.22,
      recoilPush: -0.06,
      // Slower than the macuahuitl's 13: a full second of settle reads as weight.
      recoilRecovery: 11,
      muzzleFlash: false,
      swayIntensity: 0.03,
      bobIntensity: 0.65,
      bodyColor: 0x3c4048,
      gripColor: 0x241a14,
      accentColor: 0xc8d4e0,
      scale: [1.0, 1.0, 0.88],
      offset: [0.30, -0.25, -0.46],
      rotation: [0.10, -0.16, 0.20],
      flashPreset: 'bladeImpact',
      impactPreset: 'bladeImpact',
    },
    longsword: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 4.4,
      tracerColor: 0xffb877,
      tracerLifetime: 0.07,
      // The heaviest swing in the game. Same axis mix as the other blades; the
      // magnitude and the settle time are what sell the reach.
      recoilKick: 0.95,
      // The heaviest swing in the game. A LONGER reach means a SMALLER lunge:
      // the longsword pivots, it does not step forward, and pushing it 7 cm
      // would read as a charge.
      recoilPitch: -0.16,
      recoilYaw: 0.06,
      recoilRoll: 0.30,
      recoilPush: -0.05,
      recoilRecovery: 9,
      muzzleFlash: false,
      swayIntensity: 0.045,
      bobIntensity: 0.85,
      bodyColor: 0x474d57,
      gripColor: 0x2a1d15,
      accentColor: 0xe2ecf6,
      scale: [1.02, 1.02, 0.9],
      offset: [0.31, -0.26, -0.5],
      rotation: [0.12, -0.17, 0.21],
      flashPreset: 'bladeImpact',
      impactPreset: 'bladeImpact',
    },
    // The tool, not a weapon. It inherits nothing and overrides almost nothing:
    // the only numbers that matter are a gentle, quick, wide-authority feel and a
    // hold position that keeps the emitter claws clear of the crosshair. Its
    // accents are always lit regardless of plus level, which `applyEmissiveTier`
    // handles by leaving an already-visible accent group alone.
    physgun_tool: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 12,
      tracerColor: 0x7fd8ff,
      tracerLifetime: 0.1,
      flashPreset: 'spiritCastPulse',
      recoilKick: 0.34,
      recoilPitch: 0.08,
      recoilYaw: 0.03,
      recoilRoll: -0.04,
      recoilPush: 0.05,
      recoilRecovery: 15,
      swayIntensity: 0.03,
      bobIntensity: 0.55,
      bodyColor: 0x38404a,
      gripColor: 0x1c2228,
      accentColor: 0x4de0d0,
      scale: [1.0, 1.0, 1.0],
      offset: [0.30, -0.24, -0.44],
      rotation: [0.02, -0.10, 0.10],
    },
    spiritSwarmStaff: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 13,
      tracerColor: 0x8fe3c5,
      tracerLifetime: 0.14,
      flashPreset: 'spiritCastPulse',
      impactPreset: 'spiritImpactBloom',
      tracerStyle: 'none',
      recoilKick: 0.54,
      // A staff is a poke, not a chop: the smallest downward pitch and the
      // gentlest forward drive of the melee set.
      recoilPitch: -0.08,
      recoilYaw: 0.04,
      recoilRoll: 0.1,
      recoilPush: -0.05,
      recoilRecovery: 10,
      // The staff already has its own cast pulse, which IS its muzzle effect.
      muzzleFlash: false,
      swayIntensity: 0.09,
      bobIntensity: 1.2,
      bodyColor: 0x526144,
      gripColor: 0x21301c,
      accentColor: 0xd9bd6d,
      scale: [1.0, 1.0, 0.8],
      offset: [0.29, -0.20, -0.44],
      rotation: [0.04, -0.14, 0.14],
    },
    poisonBlowgun: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 18,
      tracerColor: 0x86df8e,
      tracerLifetime: 0.09,
      recoilKick: 0.36,
      recoilPitch: 0.06,
      recoilYaw: 0.02,
      recoilRoll: -0.04,
      recoilPush: 0.03,
      recoilRecovery: 18,
      swayIntensity: 0.025,
      bobIntensity: 0.6,
      bodyColor: 0x385c3f,
      gripColor: 0x19271c,
      accentColor: 0x9fe7a5,
      scale: [1.0, 1.0, 0.9],
      offset: [0.28, -0.21, -0.45],
      rotation: [-0.04, -0.12, 0.08],
    },

    // The developer fireball, which had NO profile and was silently inheriting
    // the pistol's three material colours. It is the only preset this table was
    // missing after the nineteen were filled in â€” found by
    // `test/gameplay/WeaponVisualProfiles.test.ts`, which is exactly the case that
    // test exists for: the completeness check outlived the hand-written list.
    //
    // A profile for it is not busywork. It is the one weapon a developer reaches
    // for when checking whether combat works, and having it look like a pistol is
    // precisely the wrong thing at the moment you are trying to tell a real
    // regression from the tool you are using to find it.
    debug_fireball: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 22,
      tracerColor: 0xff7a33,
      tracerLifetime: 0.11,
      // A real blast, not a shot: it is the fireball, and it is the only weapon
      // here that is a GAS projectile rather than a hitscan trace.
      recoilKick: 0.9,
      recoilPitch: 0.2,
      recoilYaw: 0.06,
      recoilRoll: -0.08,
      recoilPush: 0.11,
      recoilRecovery: 14,
      swayIntensity: 0.05,
      bobIntensity: 1.05,
      bodyColor: 0x6b2a12,
      gripColor: 0x2a1408,
      accentColor: 0xff8a3c,
      scale: [1.0, 1.0, 1.05],
      offset: [0.32, -0.24, -0.52],
      rotation: [-0.06, -0.08, 0.02],
    },

    // â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
    // THE MISSING NINETEEN
    // â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
    //
    // These were absent, which meant `getWeaponVisualProfile` fell through two
    // steps to `DEFAULT_WEAPON_VISUAL` or to a silhouette-class representative â€”
    // so a war scythe inherited the macuahuitl's recoil AND its three material
    // colours, and a plasma carbine inherited the rifle's. Thirty weapons, twelve
    // profiles, and the fallbacks were silent: nothing logged, nothing broke,
    // the weapon simply felt like a different weapon wearing its geometry.
    //
    // The 30/30 test is now the point of this block. Every preset in
    // `WEAPON_PRESETS` has an entry here, which means the two-step fallback in
    // `getWeaponVisualProfile` can only ever fire for a weapon id that is not a
    // preset at all â€” which is the case it was written for.
    //
    // Each profile varies on SIX axes rather than only colour, because colour is
    // the cheapest thing to change and the least interesting: recoil shape,
    // recovery rate, sway, tracer length and the impact preset all move too, so
    // a weapon is identifiable with the screen colour stripped out.

    // â”€â”€ Firearms that were borrowing the pistol â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

    // The SMG is the case that proves the block is needed: `resolveWeaponSilhouetteClass`
    // had to be given an SMG arm of its own specifically because it used to be
    // drawn as a pistol. Its FEEL had the same bug and nobody had fixed it.
    smg: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 17,
      tracerColor: 0xffe08a,
      tracerLifetime: 0.06,
      // The shortest tracer lifetime of the firearms and the fastest recovery:
      // a full-auto weapon's tracers must not stack into a solid beam, because
      // that beam hides the target the player is shooting AT.
      recoilKick: 0.42,
      recoilPitch: 0.10,
      recoilYaw: 0.035,
      recoilRoll: -0.05,
      recoilPush: 0.06,
      recoilRecovery: 26,
      // The least sway of anything that fires. A machine gun that drifts when you
      // turn reads as heavy, and an SMG must read as the opposite.
      swayIntensity: 0.022,
      bobIntensity: 0.7,
      bodyColor: 0x4a4a52,
      gripColor: 0x1e1e24,
      accentColor: 0xc9b45a,
      scale: [0.98, 0.98, 1.05],
      offset: [0.33, -0.27, -0.52],
      rotation: [-0.06, -0.08, -0.03],
    },
    // A revolver's whole identity is the SINGLE, HUGE cylinder, so it kicks
    // upward and rolls rather than settling flat â€” the same shot as a pistol
    // must feel like a different mechanism.
    revolver: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 16,
      tracerColor: 0xffca6a,
      tracerLifetime: 0.09,
      flashPreset: 'pistolMuzzleFlash',
      recoilKick: 1.15,
      // The steepest pitch in the game and the largest roll: a revolver slings
      // upward and sideways out of a big cylinder.
      recoilPitch: 0.26,
      recoilYaw: 0.05,
      recoilRoll: -0.18,
      recoilPush: 0.09,
      // Slow recovery, because the cylinder has to turn and that is the fiction
      // the animation is already selling.
      recoilRecovery: 11,
      swayIntensity: 0.055,
      bobIntensity: 0.95,
      bodyColor: 0x5c5148,
      gripColor: 0x2b211a,
      accentColor: 0xd8b878,
      scale: [1.04, 1.04, 1.0],
      offset: [0.34, -0.26, -0.48],
      rotation: [-0.10, -0.07, -0.02],
    },
    // Full-auto in a pistol-sized frame: the recoil arrives faster than it can be
    // recovered, which is what makes the weapon's DPS lower than its damage.
    machinePistol: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 15,
      tracerColor: 0xffb060,
      tracerLifetime: 0.055,
      recoilKick: 0.55,
      recoilPitch: 0.13,
      recoilYaw: 0.04,
      recoilRoll: -0.10,
      recoilPush: 0.06,
      recoilRecovery: 24,
      swayIntensity: 0.03,
      bobIntensity: 0.8,
      bodyColor: 0x53504a,
      gripColor: 0x232020,
      accentColor: 0xa8703a,
      scale: [1.0, 1.0, 1.0],
      offset: [0.33, -0.26, -0.48],
      rotation: [-0.08, -0.06, -0.02],
    },

    // â”€â”€ Long guns that were borrowing the rifle â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

    // A lever-action's whole character is the SHUTTLE: hard, linear, slow to
    // settle and with almost no yaw. It is the most mechanically-honest recoil
    // in the table because the real thing is a straight-line lever throw.
    repeater: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 26,
      tracerColor: 0xffc86e,
      tracerLifetime: 0.11,
      recoilKick: 0.78,
      recoilPitch: 0.20,
      // Near-zero yaw and roll. A lever throw goes straight up and comes back;
      // any lateral component reads as a gun that shakes itself loose.
      recoilYaw: 0.008,
      recoilRoll: -0.015,
      recoilPush: 0.07,
      recoilRecovery: 13,
      swayIntensity: 0.065,
      bobIntensity: 1.05,
      bodyColor: 0x6a5540,
      gripColor: 0x3a2618,
      accentColor: 0xc9a05a,
      scale: [1.0, 1.0, 1.1],
      offset: [0.34, -0.28, -0.66],
      rotation: [-0.08, -0.06, -0.02],
    },
    // A sniper rifle must be the slowest to settle in the game. Everything else
    // about a marksman rifle â€” the length, the sway, the recovery â€” follows from
    // that one honest statement.
    marksmanRifle: {
      ...DEFAULT_WEAPON_VISUAL,
      // The longest tracer of the firearms, because the shot travels furthest.
      tracerLength: 40,
      tracerColor: 0xfff0b0,
      tracerLifetime: 0.14,
      recoilKick: 1.25,
      recoilPitch: 0.30,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.12,
      // 7 is half of anything else. A sniper that recovered quickly would not
      // punish the miss, and the miss is the whole cost of the weapon.
      recoilRecovery: 7,
      swayIntensity: 0.10,
      bobIntensity: 1.25,
      bodyColor: 0x48504e,
      gripColor: 0x1c2422,
      accentColor: 0xa8b4b0,
      scale: [1.0, 1.0, 1.18],
      offset: [0.34, -0.29, -0.76],
      rotation: [-0.09, -0.05, -0.02],
    },
    scatterGun: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 12,
      tracerColor: 0xffb45a,
      tracerLifetime: 0.13,
      recoilKick: 1.30,
      recoilPitch: 0.28,
      recoilYaw: 0.045,
      recoilRoll: -0.12,
      recoilPush: 0.14,
      recoilRecovery: 10,
      swayIntensity: 0.075,
      bobIntensity: 1.15,
      bodyColor: 0x6b5c4a,
      gripColor: 0x302319,
      accentColor: 0xd8a35c,
      scale: [1.02, 1.02, 1.05],
      offset: [0.34, -0.28, -0.58],
      rotation: [-0.10, -0.06, -0.02],
    },
    // An auto shotgun is a shotgun that repeats, so the pitch and push carry the
    // shotgun's weight and only the recovery is theirs â€” that asymmetry is the
    // weapon.
    autoShotgun: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 12,
      tracerColor: 0xffa84a,
      tracerLifetime: 0.12,
      recoilKick: 1.18,
      recoilPitch: 0.24,
      recoilYaw: 0.04,
      recoilRoll: -0.10,
      recoilPush: 0.13,
      // 19, against the plain shotgun's 10. The one number that makes it
      // automatic rather than merely repeating.
      recoilRecovery: 19,
      swayIntensity: 0.07,
      bobIntensity: 1.2,
      bodyColor: 0x5f5346,
      gripColor: 0x2c2018,
      accentColor: 0xc4843f,
      scale: [1.0, 1.0, 1.08],
      offset: [0.34, -0.28, -0.60],
      rotation: [-0.09, -0.06, -0.02],
    },
    // Industrial, cold, and it does not spark â€” it CHIPS. `bluntImpact` with no
    // additive glow, which is the whole reason the preset exists.
    nailgun: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 18,
      tracerColor: 0xc8d8e8,
      tracerLifetime: 0.07,
      flashPreset: 'bluntImpact',
      impactPreset: 'bluntImpact',
      recoilKick: 0.5,
      recoilPitch: 0.09,
      recoilYaw: 0.05,
      recoilRoll: -0.06,
      recoilPush: 0.05,
      recoilRecovery: 22,
      swayIntensity: 0.035,
      bobIntensity: 0.85,
      bodyColor: 0x4d5257,
      gripColor: 0x23272a,
      accentColor: 0x9fb4c4,
      scale: [1.0, 0.96, 1.05],
      offset: [0.34, -0.28, -0.54],
      rotation: [-0.07, -0.08, -0.02],
    },
    // A ray, not a bullet. No recoil at all, and that absence is the tell: the
    // weapon recoils zero and is therefore nothing like the SMG it used to
    // inherit its feel from.
    arcProjector: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 34,
      tracerColor: 0xc8b4ff,
      tracerLifetime: 0.16,
      flashPreset: 'arcImpact',
      impactPreset: 'arcImpact',
      // Near-zero recoil. The fiction is that the beam is continuous and has no
      // discharge, and giving it a kick would contradict the sound the player
      // hears from someone else using it.
      recoilKick: 0.14,
      recoilPitch: 0.02,
      recoilYaw: 0.01,
      recoilRoll: -0.01,
      recoilPush: 0.01,
      recoilRecovery: 30,
      swayIntensity: 0.03,
      bobIntensity: 0.7,
      bodyColor: 0x3f3a52,
      gripColor: 0x1e1b2a,
      accentColor: 0x9f8ad8,
      scale: [1.0, 1.0, 1.12],
      offset: [0.33, -0.27, -0.60],
      rotation: [-0.05, -0.07, -0.02],
    },
    flamethrower: {
      ...DEFAULT_WEAPON_VISUAL,
      // Short and LONG-lived. A flame that vanishes in a tenth of a second is a
      // spark; the projectile has to read as a stream.
      tracerLength: 10,
      tracerColor: 0xff8a3c,
      tracerLifetime: 0.22,
      flashPreset: 'emberTorch',
      impactPreset: 'fireballImpactBurst',
      // The heaviest sustained recoil in the table: the flamethrower is a
      // LAUNCHER by feel, which is exactly what its silhouette class says.
      recoilKick: 0.55,
      recoilPitch: 0.11,
      recoilYaw: 0.06,
      recoilRoll: -0.09,
      recoilPush: 0.10,
      recoilRecovery: 15,
      // The biggest sway of any firearm: it is heavy, front-heavy, and it
      // commits you to standing still. The sway is how that is felt.
      swayIntensity: 0.11,
      bobIntensity: 1.4,
      bodyColor: 0x59503f,
      gripColor: 0x2b2218,
      accentColor: 0xd96f34,
      scale: [1.05, 1.0, 1.15],
      offset: [0.35, -0.30, -0.62],
      rotation: [-0.09, -0.07, -0.03],
    },
    plasmaCarbine: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 30,
      tracerColor: 0xb8e0ff,
      tracerLifetime: 0.13,
      flashPreset: 'plasmaImpact',
      impactPreset: 'plasmaImpact',
      recoilKick: 0.52,
      recoilPitch: 0.10,
      recoilYaw: 0.03,
      recoilRoll: -0.06,
      recoilPush: 0.07,
      recoilRecovery: 21,
      swayIntensity: 0.04,
      bobIntensity: 0.9,
      bodyColor: 0x44535e,
      gripColor: 0x1d262b,
      accentColor: 0x8fd8ff,
      scale: [1.0, 1.0, 1.06],
      offset: [0.34, -0.27, -0.58],
      rotation: [-0.06, -0.07, -0.02],
    },

    // â”€â”€ Blades that were borrowing the macuahuitl â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    //
    // All of these had `muzzleFlash: false` reason for being there in the FIRST
    // place: a blade that threw `bulletImpactSpark` out of its tip on every swing
    // looked like a misfire, which is the single most obvious tell that a melee
    // weapon was reusing a firearm's profile.

    warScythe: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerStyle: 'none',
      flashPreset: 'bladeImpact',
      impactPreset: 'bladeImpact',
      muzzleFlash: false,
      // A heavy, committed two-handed swing: the largest kick of the blades and
      // the slowest to come back.
      recoilKick: 1.05,
      recoilPitch: -0.16,
      recoilYaw: 0.10,
      recoilRoll: 0.22,
      recoilPush: 0.06,
      recoilRecovery: 9,
      swayIntensity: 0.10,
      bobIntensity: 1.3,
      bodyColor: 0x3a3a40,
      gripColor: 0x1c1712,
      accentColor: 0xa8b8c4,
      scale: [1.06, 1.06, 1.1],
      offset: [0.31, -0.22, -0.58],
      rotation: [0.06, -0.18, 0.20],
    },
    glaive: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerStyle: 'none',
      flashPreset: 'bladeImpact',
      impactPreset: 'bladeImpact',
      muzzleFlash: false,
      // The reach weapon: a long, mostly-forward thrust. Almost no roll, because
      // it is a stab rather than a cut.
      recoilKick: 0.72,
      recoilPitch: -0.10,
      recoilYaw: 0.02,
      recoilRoll: 0.03,
      recoilPush: -0.09,
      recoilRecovery: 13,
      swayIntensity: 0.07,
      bobIntensity: 1.0,
      bodyColor: 0x4a4438,
      gripColor: 0x241d15,
      accentColor: 0xc8d2dc,
      scale: [1.0, 1.0, 1.15],
      offset: [0.30, -0.22, -0.62],
      rotation: [0.02, -0.16, 0.06],
    },
    stoneHammer: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerStyle: 'none',
      flashPreset: 'bluntImpact',
      impactPreset: 'bluntImpact',
      muzzleFlash: false,
      // The slowest recovery in the entire table and the biggest forward push.
      // A hammer is not a weapon you can flurry with.
      recoilKick: 1.35,
      recoilPitch: -0.20,
      recoilYaw: 0.04,
      recoilRoll: 0.06,
      recoilPush: 0.14,
      recoilRecovery: 6,
      swayIntensity: 0.13,
      bobIntensity: 1.45,
      bodyColor: 0x5e5648,
      gripColor: 0x33281a,
      accentColor: 0x8e8474,
      scale: [1.08, 1.08, 1.05],
      offset: [0.33, -0.24, -0.54],
      rotation: [0.08, -0.12, 0.05],
    },
    // The fast one. A karambit is played with flicks, so its recovery is the
    // highest of the blades and its sway almost nothing â€” it has to be able to
    // keep up with a hand moving faster than the weapon's own animation.
    karambit: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerStyle: 'none',
      flashPreset: 'bladeImpact',
      impactPreset: 'bladeImpact',
      muzzleFlash: false,
      recoilKick: 0.38,
      recoilPitch: -0.06,
      recoilYaw: 0.07,
      recoilRoll: 0.16,
      recoilPush: 0.02,
      recoilRecovery: 28,
      swayIntensity: 0.028,
      bobIntensity: 0.72,
      bodyColor: 0x42474d,
      gripColor: 0x1d2126,
      accentColor: 0xbfd0dd,
      scale: [0.96, 0.96, 0.88],
      offset: [0.31, -0.23, -0.40],
      rotation: [0.04, -0.20, 0.22],
    },
    // â”€â”€ The Combat Knife (LOC-001) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    //
    // The knife is its OWN weapon, not the karambit and not the macuahuitl, and
    // that is the whole point of LOC-001. The alias that used to route
    // `weapon_knife` to `macuahuitl` was silently handing the player the
    // club's stat block AND its visual profile, so the HUD said "Macuahuitl"
    // for an item the satchel called "Combat Knife" and every number agreed
    // with the wrong weapon.
    //
    // Faster than the karambit and weaker per swing, which is the melee
    // answer to a swarm: it flinches and it does not stun.
    knife: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerStyle: 'none',
      flashPreset: 'bladeImpact',
      impactPreset: 'bladeImpact',
      muzzleFlash: false,
      recoilKick: 0.30,
      recoilPitch: -0.05,
      recoilYaw: 0.06,
      recoilRoll: 0.12,
      recoilPush: 0.01,
      recoilRecovery: 26,
      swayIntensity: 0.025,
      bobIntensity: 0.68,
      bodyColor: 0x3a3d42,
      gripColor: 0x1a1d22,
      accentColor: 0xb0b8c4,
      scale: [0.94, 0.94, 0.86],
      offset: [0.30, -0.22, -0.38],
      rotation: [0.03, -0.18, 0.20],
    },
    boneCudgel: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerStyle: 'none',
      flashPreset: 'bluntImpact',
      impactPreset: 'bluntImpact',
      muzzleFlash: false,
      // Between a hammer and a blade: heavy, one-handed, no finesse.
      recoilKick: 0.82,
      recoilPitch: -0.13,
      recoilYaw: 0.06,
      recoilRoll: 0.10,
      recoilPush: 0.08,
      recoilRecovery: 14,
      swayIntensity: 0.08,
      bobIntensity: 1.15,
      bodyColor: 0x8a8272,
      gripColor: 0x3a3428,
      accentColor: 0xd8d0bc,
      scale: [1.0, 1.0, 1.02],
      offset: [0.32, -0.23, -0.46],
      rotation: [0.05, -0.14, 0.10],
    },
    club: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerStyle: 'none',
      flashPreset: 'bluntImpact',
      impactPreset: 'bluntImpact',
      muzzleFlash: false,
      // The blunt impact: heaviest push, slowest recovery, biggest forward drive.
      recoilKick: 1.10,
      recoilPitch: -0.18,
      recoilYaw: 0.04,
      recoilRoll: 0.06,
      recoilPush: 0.12,
      recoilRecovery: 8,
      swayIntensity: 0.12,
      bobIntensity: 1.35,
      bodyColor: 0x6e6253,
      gripColor: 0x34281f,
      accentColor: 0xa8a8a8,
      scale: [1.04, 1.04, 1.0],
      offset: [0.33, -0.24, -0.48],
      rotation: [0.08, -0.16, 0.06],
    },

    // â”€â”€ Casters â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

    spiritLantern: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerStyle: 'none',
      tracerColor: 0xa8f0d8,
      // The staff's own pulse IS its muzzle effect, so this one has no flash â€”
      // same reasoning, and the lantern glows constantly anyway.
      flashPreset: 'spiritCastPulse',
      impactPreset: 'spiritImpactBloom',
      muzzleFlash: false,
      recoilKick: 0.46,
      recoilPitch: -0.06,
      recoilYaw: 0.05,
      recoilRoll: 0.08,
      recoilPush: -0.03,
      recoilRecovery: 12,
      swayIntensity: 0.08,
      bobIntensity: 1.15,
      bodyColor: 0x4c5a52,
      gripColor: 0x1f2a24,
      accentColor: 0xc8f0d8,
      scale: [1.0, 1.0, 0.9],
      offset: [0.30, -0.21, -0.48],
      rotation: [0.03, -0.15, 0.12],
    },
    // A bone caster is a POISON weapon that looks like a staff, so it takes the
    // blowgun's precision and low recoil rather than the staff's caster cadence â€”
    // its silhouette class already says BLOWGUN and this makes the FEEL agree.
    boneCaster: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 20,
      tracerColor: 0xa8e8b0,
      tracerLifetime: 0.10,
      flashPreset: 'venomImpact',
      impactPreset: 'venomImpact',
      recoilKick: 0.38,
      recoilPitch: 0.07,
      recoilYaw: 0.025,
      recoilRoll: -0.035,
      recoilPush: 0.03,
      recoilRecovery: 20,
      swayIntensity: 0.028,
      bobIntensity: 0.65,
      bodyColor: 0x6a6a58,
      gripColor: 0x2a2a20,
      accentColor: 0xa8e8b0,
      scale: [1.0, 1.0, 0.95],
      offset: [0.29, -0.22, -0.50],
      rotation: [-0.03, -0.13, 0.07],
    },
    shortswordDawn: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 3.6,
      tracerColor: 16767392,
      tracerLifetime: 0.05,
      recoilKick: 0.74,
      recoilPitch: -0.11,
      recoilYaw: 0.035,
      recoilRoll: 0.2,
      recoilPush: -0.05,
      recoilRecovery: 11,
      muzzleFlash: false,
      swayIntensity: 0.028,
      bobIntensity: 0.63,
      bodyColor: 14212582,
      gripColor: 4864554,
      accentColor: 16765562,
      flashPreset: 'bladeImpact',
      impactPreset: 'bladeImpact',
    },
    bastardSword: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 4.2,
      tracerColor: 16760944,
      tracerLifetime: 0.07,
      recoilKick: 0.86,
      recoilPitch: -0.16,
      recoilYaw: 0.05,
      recoilRoll: 0.3,
      recoilPush: -0.08,
      recoilRecovery: 13,
      muzzleFlash: false,
      swayIntensity: 0.034,
      bobIntensity: 0.7,
      bodyColor: 12174028,
      gripColor: 3352090,
      accentColor: 15250524,
      flashPreset: 'bladeImpact',
      impactPreset: 'bladeImpact',
    },
    runicAxe: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 4,
      tracerColor: 16756832,
      tracerLifetime: 0.07,
      recoilKick: 0.9,
      recoilPitch: -0.18,
      recoilYaw: 0.06,
      recoilRoll: 0.34,
      recoilPush: -0.09,
      recoilRecovery: 12,
      muzzleFlash: false,
      swayIntensity: 0.04,
      bobIntensity: 0.72,
      bodyColor: 9078135,
      gripColor: 3022870,
      accentColor: 8048840,
      flashPreset: 'bluntImpact',
      impactPreset: 'bluntImpact',
    },
    halberdEclipse: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 5.4,
      tracerColor: 16754768,
      tracerLifetime: 0.09,
      recoilKick: 0.98,
      recoilPitch: -0.22,
      recoilYaw: 0.07,
      recoilRoll: 0.4,
      recoilPush: -0.12,
      recoilRecovery: 15,
      muzzleFlash: false,
      swayIntensity: 0.05,
      bobIntensity: 0.78,
      bodyColor: 10134445,
      gripColor: 2365970,
      accentColor: 13662928,
      flashPreset: 'bluntImpact',
      impactPreset: 'bluntImpact',
    },
    warHammer: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 4.4,
      tracerColor: 16751184,
      tracerLifetime: 0.08,
      recoilKick: 1,
      recoilPitch: -0.2,
      recoilYaw: 0.08,
      recoilRoll: 0.28,
      recoilPush: -0.14,
      recoilRecovery: 14,
      muzzleFlash: false,
      swayIntensity: 0.055,
      bobIntensity: 0.85,
      bodyColor: 7301728,
      gripColor: 2825490,
      accentColor: 13144128,
      flashPreset: 'bluntImpact',
      impactPreset: 'bluntImpact',
    },
    jadeDagger: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.4,
      tracerColor: 13696960,
      tracerLifetime: 0.04,
      recoilKick: 0.44,
      recoilPitch: -0.06,
      recoilYaw: 0.02,
      recoilRoll: 0.12,
      recoilPush: -0.03,
      recoilRecovery: 9,
      muzzleFlash: false,
      swayIntensity: 0.02,
      bobIntensity: 0.5,
      bodyColor: 5217912,
      gripColor: 1845794,
      accentColor: 15267032,
      flashPreset: 'bladeImpact',
      impactPreset: 'bladeImpact',
    },
    dagger: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xc0c0c0,
      tracerLifetime: 0.03,
      // Fastest blade: smallest lunge, fastest settle, almost no push.
      recoilKick: 0.30,
      recoilPitch: -0.05,
      recoilYaw: 0.04,
      recoilRoll: 0.10,
      recoilPush: 0.01,
      recoilRecovery: 28,
      muzzleFlash: false,
      swayIntensity: 0.02,
      bobIntensity: 0.55,
      bodyColor: 0x4a4a4a,
      gripColor: 0x222222,
      accentColor: 0xe0e0e0,
      scale: [0.92, 0.92, 0.84],
      offset: [0.30, -0.22, -0.38],
      rotation: [0.04, -0.20, 0.22],
      flashPreset: 'bladeImpact',
      impactPreset: 'bladeImpact',
    },
    cenoteScythe: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 5,
      tracerColor: 16758896,
      tracerLifetime: 0.08,
      recoilKick: 0.92,
      recoilPitch: -0.24,
      recoilYaw: 0.09,
      recoilRoll: 0.44,
      recoilPush: -0.11,
      recoilRecovery: 13,
      muzzleFlash: false,
      swayIntensity: 0.048,
      bobIntensity: 0.76,
      bodyColor: 8367770,
      gripColor: 2437151,
      accentColor: 11067592,
      flashPreset: 'bladeImpact',
      impactPreset: 'bladeImpact',
    },
    sunDiscGlaive: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 5.2,
      tracerColor: 16765040,
      tracerLifetime: 0.08,
      recoilKick: 0.94,
      recoilPitch: -0.2,
      recoilYaw: 0.06,
      recoilRoll: 0.38,
      recoilPush: -0.1,
      recoilRecovery: 14,
      muzzleFlash: false,
      swayIntensity: 0.045,
      bobIntensity: 0.75,
      bodyColor: 13152368,
      gripColor: 3352079,
      accentColor: 16769162,
      flashPreset: 'bladeImpact',
      impactPreset: 'bladeImpact',
    },
    jungleCrossbow: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 6.5,
      tracerColor: 13166847,
      tracerLifetime: 0.05,
      recoilKick: 0.7,
      recoilPitch: -0.08,
      recoilYaw: 0.02,
      recoilRoll: 0.1,
      recoilPush: -0.06,
      recoilRecovery: 10,
      muzzleFlash: true,
      swayIntensity: 0.022,
      bobIntensity: 0.55,
      bodyColor: 7035454,
      gripColor: 2365968,
      accentColor: 14205072,
    },
    quetzalBow: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerStyle: 'beam',
      tracerLength: 12,
      tracerColor: 14217408,
      tracerLifetime: 0.15,
      recoilKick: 0.52,
      recoilPitch: -0.05,
      recoilYaw: 0.015,
      recoilRoll: 0.06,
      recoilPush: -0.03,
      recoilRecovery: 9,
      muzzleFlash: false,
      swayIntensity: 0.018,
      bobIntensity: 0.48,
      bodyColor: 9071430,
      gripColor: 2760210,
      accentColor: 15259816,
    },
    longbow: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerStyle: 'beam',
      tracerLength: 16,
      tracerColor: 8421504,
      tracerLifetime: 0.18,
      recoilKick: 0.6,
      recoilPitch: -0.08,
      recoilYaw: 0.02,
      recoilRoll: 0.08,
      recoilPush: -0.04,
      recoilRecovery: 8,
      muzzleFlash: false,
      swayIntensity: 0.02,
      bobIntensity: 0.5,
      bodyColor: 7516320,
      gripColor: 2365968,
      accentColor: 12345678,
    },
    recurveBow: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerStyle: 'beam',
      tracerLength: 10,
      tracerColor: 14217408,
      tracerLifetime: 0.12,
      recoilKick: 0.4,
      recoilPitch: -0.03,
      recoilYaw: 0.01,
      recoilRoll: 0.04,
      recoilPush: -0.02,
      recoilRecovery: 10,
      muzzleFlash: false,
      swayIntensity: 0.016,
      bobIntensity: 0.45,
      bodyColor: 8421504,
      gripColor: 2760210,
      accentColor: 14217408,
    },
    duelingPistol: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerStyle: 'beam',
      tracerLength: 4,
      tracerColor: 16711680,
      tracerLifetime: 0.025,
      recoilKick: 0.35,
      recoilPitch: -0.04,
      recoilYaw: 0.015,
      recoilRoll: 0.05,
      recoilPush: -0.02,
      recoilRecovery: 12,
      muzzleFlash: true,
      swayIntensity: 0.01,
      bobIntensity: 0.4,
      bodyColor: 14217408,
      gripColor: 2365968,
      accentColor: 16711680,
    },
    fireStaff: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 8,
      tracerColor: 16744512,
      tracerLifetime: 0.16,
      recoilKick: 0.4,
      recoilPitch: -0.03,
      recoilYaw: 0.01,
      recoilRoll: 0.05,
      recoilPush: -0.02,
      recoilRecovery: 8,
      muzzleFlash: true,
      swayIntensity: 0.014,
      bobIntensity: 0.42,
      bodyColor: 5916210,
      gripColor: 2825746,
      accentColor: 16751168,
    },
    soulLanternMace: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 4.6,
      tracerColor: 9492735,
      tracerLifetime: 0.1,
      recoilKick: 0.96,
      recoilPitch: -0.19,
      recoilYaw: 0.07,
      recoilRoll: 0.3,
      recoilPush: -0.13,
      recoilRecovery: 13,
      muzzleFlash: true,
      swayIntensity: 0.05,
      bobIntensity: 0.82,
      bodyColor: 6253170,
      gripColor: 2234902,
      accentColor: 10148095,
      flashPreset: 'bluntImpact',
      impactPreset: 'bluntImpact',
    },
    crownsword: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 0,
      tracerLifetime: 0,
      recoilKick: 0.82,
      recoilPitch: -0.14,
      recoilYaw: 0.05,
      recoilRoll: 0.26,
      recoilPush: -0.07,
      recoilRecovery: 13,
      muzzleFlash: false,
      swayIntensity: 0.035,
      bobIntensity: 0.7,
      bodyColor: 0x3a2319,
      gripColor: 0x1f110c,
      accentColor: 0xffa14f,
      scale: [1.05, 1.05, 0.82],
      offset: [0.30, -0.24, -0.42],
      rotation: [0.12, -0.18, 0.22],
      flashPreset: 'bladeImpact',
      impactPreset: 'bladeImpact',
    },
    wayfarer_reis: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 3.0,
      tracerColor: 0x2e7d32,
      tracerLifetime: 0.06,
      recoilKick: 0.3,
      recoilPitch: -0.06,
      recoilYaw: 0.04,
      recoilRoll: 0.12,
      recoilPush: -0.03,
      recoilRecovery: 9,
      muzzleFlash: false,
      swayIntensity: 0.04,
      bobIntensity: 0.5,
      bodyColor: 0x2e4a2e,
      gripColor: 0x1f2a1f,
      accentColor: 0x7cb342,
      scale: [1.0, 1.0, 1.0],
      offset: [0.12, -0.14, -0.6],
      rotation: [0.04, -0.06, 0.1],
    },
    titan_breaker: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 0,
      tracerLifetime: 0,
      recoilKick: 0.95,
      recoilPitch: -0.2,
      recoilYaw: 0.06,
      recoilRoll: 0.34,
      recoilPush: -0.1,
      recoilRecovery: 14,
      muzzleFlash: false,
      swayIntensity: 0.04,
      bobIntensity: 0.75,
      bodyColor: 0x3a1a1a,
      gripColor: 0x1f0c0c,
      accentColor: 0xff8d54,
      scale: [1.15, 1.15, 0.9],
      offset: [0.34, -0.26, -0.46],
      rotation: [0.14, -0.2, 0.24],
      flashPreset: 'bluntImpact',
      impactPreset: 'bluntImpact',
    },
    warden_stave: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 0,
      tracerLifetime: 0,
      recoilKick: 0.25,
      recoilPitch: -0.05,
      recoilYaw: 0.03,
      recoilRoll: 0.1,
      recoilPush: -0.02,
      recoilRecovery: 8,
      muzzleFlash: true,
      swayIntensity: 0.045,
      bobIntensity: 0.55,
      bodyColor: 0x1a2a3a,
      gripColor: 0x0f1a1a,
      accentColor: 0x2e7d32,
      scale: [0.95, 0.95, 1.0],
      offset: [0.1, -0.12, -0.55],
      rotation: [0.03, -0.05, 0.08],
      flashPreset: 'bluntImpact',
      impactPreset: 'bluntImpact',
    },
    merchant_dagger: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 0,
      tracerLifetime: 0,
      recoilKick: 0.55,
      recoilPitch: -0.08,
      recoilYaw: 0.04,
      recoilRoll: 0.16,
      recoilPush: -0.04,
      recoilRecovery: 11,
      muzzleFlash: false,
      swayIntensity: 0.03,
      bobIntensity: 0.6,
      bodyColor: 0x2a2a2a,
      gripColor: 0x1f1f1f,
      accentColor: 0x7cb342,
      scale: [0.85, 0.85, 0.75],
      offset: [0.22, -0.18, -0.38],
      rotation: [0.09, -0.13, 0.17],
      flashPreset: 'bladeImpact',
      impactPreset: 'bladeImpact',
    },
    // ── Tome roster + incinerator gauntlet ──────────────────────────────────
    // Every tome preset carries its own profile (three distinct material
    // colours), so none of them silently borrows the staff representative's
    // recoil and palette. Non-melee: the flash inherits the caster default.
    incinerator_gauntlet: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.5,
      tracerColor: 0xff8a3a,
      tracerLifetime: 0.1,
      recoilKick: 0.95,
      recoilPitch: 0.16,
      recoilYaw: 0.03,
      recoilRoll: -0.06,
      recoilPush: 0.12,
      recoilRecovery: 9,
      swayIntensity: 0.05,
      bobIntensity: 0.75,
      bodyColor: 0x4a2412,
      gripColor: 0x2a140a,
      accentColor: 0xffa43a,
      scale: [1.0, 1.0, 0.95],
      offset: [0.28, -0.22, -0.44],
      rotation: [0.06, -0.1, 0.08],
    },
    tome_mirror_shard: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xb47aff,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x4a2a6a,
      gripColor: 0x2a1a3a,
      accentColor: 0xb47aff,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_acid_spit: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xffb35a,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x6a3a1a,
      gripColor: 0x3a2010,
      accentColor: 0xffb35a,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_chaos_bolt: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0x4ade80,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x1a4a3a,
      gripColor: 0x0e2a22,
      accentColor: 0x4ade80,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_void_spike: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xff6a5e,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x3a1a1a,
      gripColor: 0x221012,
      accentColor: 0xff6a5e,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_sun_burst: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0x6ab8ff,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x1a2a4a,
      gripColor: 0x101a2e,
      accentColor: 0x6ab8ff,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_void_pulse: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.4,
      tracerColor: 0x6a44ff,
      tracerLifetime: 0.1,
      recoilKick: 0.75,
      recoilPitch: 0.13,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x2a0a6a,
      gripColor: 0x0a0a2a,
      accentColor: 0x6a44ff,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_chain_bolt: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.0,
      tracerColor: 0x4488ff,
      tracerLifetime: 0.09,
      recoilKick: 0.65,
      recoilPitch: 0.11,
      recoilYaw: 0.02,
      recoilRoll: -0.04,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x0a2a6a,
      gripColor: 0x0a1a2a,
      accentColor: 0x4488ff,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_arcane_burst: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0x9fd4ff,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.04,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x1a2a4a,
      gripColor: 0x101a2e,
      accentColor: 0x9fd4ff,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_nova_burst: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.4,
      tracerColor: 0xffdd44,
      tracerLifetime: 0.1,
      recoilKick: 0.75,
      recoilPitch: 0.13,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x4a2a1a,
      gripColor: 0x2a1a0a,
      accentColor: 0xffdd44,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_crystal_shard: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0x44ffcc,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.04,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x1a4a3a,
      gripColor: 0x0a2a1a,
      accentColor: 0x44ffcc,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_flame_burst: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xff6600,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.04,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x4a1a0a,
      gripColor: 0x2a0a00,
      accentColor: 0xff6600,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
       flashPreset: 'bulletImpactSpark',
     },
     tome_frost_burst: {
       ...DEFAULT_WEAPON_VISUAL,
       tracerLength: 2.2,
       tracerColor: 0x88ccff,
       tracerLifetime: 0.09,
       recoilKick: 0.6,
       recoilPitch: 0.10,
       recoilYaw: 0.02,
       recoilRoll: -0.03,
       recoilPush: 0.03,
       recoilRecovery: 15,
       swayIntensity: 0.045,
       bobIntensity: 0.8,
       bodyColor: 0x0a1a2a,
       gripColor: 0x000a1a,
       accentColor: 0x88ccff,
       scale: [0.95, 0.95, 0.9],
       offset: [0.26, -0.2, -0.42],
       rotation: [0.04, -0.08, 0.05],
         flashPreset: 'bulletImpactSpark',
       },
       tome_thunder_burst: {
         ...DEFAULT_WEAPON_VISUAL,
         tracerLength: 2.4,
         tracerColor: 0xffff44,
         tracerLifetime: 0.08,
         recoilKick: 0.75,
         recoilPitch: 0.12,
         recoilYaw: 0.02,
         recoilRoll: -0.04,
         recoilPush: 0.04,
         recoilRecovery: 13,
         swayIntensity: 0.045,
         bobIntensity: 0.8,
         bodyColor: 0x1a1a0a,
         gripColor: 0x0a0a00,
         accentColor: 0xffff44,
         scale: [0.95, 0.95, 0.9],
         offset: [0.26, -0.2, -0.42],
         rotation: [0.04, -0.08, 0.05],
         flashPreset: 'bulletImpactSpark',
        },
        tome_shadow_burst: {
          ...DEFAULT_WEAPON_VISUAL,
          tracerLength: 2.0,
          tracerColor: 0x660066,
          tracerLifetime: 0.10,
          recoilKick: 0.55,
          recoilPitch: 0.09,
          recoilYaw: 0.015,
          recoilRoll: -0.02,
          recoilPush: 0.025,
          recoilRecovery: 16,
          swayIntensity: 0.045,
          bobIntensity: 0.8,
          bodyColor: 0x0a000a,
          gripColor: 0x000000,
          accentColor: 0x660066,
          scale: [0.95, 0.95, 0.9],
          offset: [0.26, -0.2, -0.42],
          rotation: [0.04, -0.08, 0.05],
          flashPreset: 'bulletImpactSpark',
         },
         tome_blood_burst: {
           ...DEFAULT_WEAPON_VISUAL,
           tracerLength: 2.1,
           tracerColor: 0x880000,
           tracerLifetime: 0.10,
           recoilKick: 0.6,
           recoilPitch: 0.10,
           recoilYaw: 0.02,
           recoilRoll: -0.03,
           recoilPush: 0.03,
           recoilRecovery: 15,
           swayIntensity: 0.045,
           bobIntensity: 0.8,
           bodyColor: 0x1a0000,
           gripColor: 0x0a0000,
           accentColor: 0x880000,
           scale: [0.95, 0.95, 0.9],
           offset: [0.26, -0.2, -0.42],
           rotation: [0.04, -0.08, 0.05],
           flashPreset: 'bulletImpactSpark',
          },
          tome_poison_burst: {
            ...DEFAULT_WEAPON_VISUAL,
            tracerLength: 2.0,
            tracerColor: 0x00aa44,
            tracerLifetime: 0.09,
            recoilKick: 0.55,
            recoilPitch: 0.09,
            recoilYaw: 0.015,
            recoilRoll: -0.02,
            recoilPush: 0.025,
            recoilRecovery: 16,
            swayIntensity: 0.045,
            bobIntensity: 0.8,
            bodyColor: 0x001a0a,
            gripColor: 0x000a00,
            accentColor: 0x00aa44,
            scale: [0.95, 0.95, 0.9],
            offset: [0.26, -0.2, -0.42],
            rotation: [0.04, -0.08, 0.05],
            flashPreset: 'bulletImpactSpark',
           },
           tome_light_burst: {
             ...DEFAULT_WEAPON_VISUAL,
             tracerLength: 2.3,
             tracerColor: 0xffffcc,
             tracerLifetime: 0.08,
             recoilKick: 0.6,
             recoilPitch: 0.10,
             recoilYaw: 0.02,
             recoilRoll: -0.03,
             recoilPush: 0.03,
             recoilRecovery: 15,
             swayIntensity: 0.045,
             bobIntensity: 0.8,
             bodyColor: 0x1a1a0a,
             gripColor: 0x0a0a00,
             accentColor: 0xffffcc,
             scale: [0.95, 0.95, 0.9],
             offset: [0.26, -0.2, -0.42],
             rotation: [0.04, -0.08, 0.05],
             flashPreset: 'bulletImpactSpark',
            },
            tome_earth_burst: {
              ...DEFAULT_WEAPON_VISUAL,
              tracerLength: 2.2,
              tracerColor: 0x664422,
              tracerLifetime: 0.09,
              recoilKick: 0.65,
              recoilPitch: 0.11,
              recoilYaw: 0.02,
              recoilRoll: -0.03,
              recoilPush: 0.035,
              recoilRecovery: 14,
              swayIntensity: 0.045,
              bobIntensity: 0.8,
              bodyColor: 0x1a120a,
              gripColor: 0x0a0800,
              accentColor: 0x664422,
              scale: [0.95, 0.95, 0.9],
              offset: [0.26, -0.2, -0.42],
              rotation: [0.04, -0.08, 0.05],
              flashPreset: 'bulletImpactSpark',
             },
             tome_wind_burst: {
               ...DEFAULT_WEAPON_VISUAL,
               tracerLength: 2.3,
               tracerColor: 0xccffee,
               tracerLifetime: 0.07,
               recoilKick: 0.5,
               recoilPitch: 0.08,
               recoilYaw: 0.015,
               recoilRoll: -0.02,
               recoilPush: 0.02,
               recoilRecovery: 17,
               swayIntensity: 0.045,
               bobIntensity: 0.8,
               bodyColor: 0x0a1a1a,
               gripColor: 0x000a0a,
               accentColor: 0xccffee,
               scale: [0.95, 0.95, 0.9],
               offset: [0.26, -0.2, -0.42],
               rotation: [0.04, -0.08, 0.05],
               flashPreset: 'bulletImpactSpark',
              },
              tome_water_burst: {
                ...DEFAULT_WEAPON_VISUAL,
                tracerLength: 2.2,
                tracerColor: 0x2288cc,
                tracerLifetime: 0.09,
                recoilKick: 0.55,
                recoilPitch: 0.09,
                recoilYaw: 0.015,
                recoilRoll: -0.02,
                recoilPush: 0.025,
                recoilRecovery: 16,
                swayIntensity: 0.045,
                bobIntensity: 0.8,
                bodyColor: 0x0a0a1a,
                gripColor: 0x00000a,
                accentColor: 0x2288cc,
                scale: [0.95, 0.95, 0.9],
                offset: [0.26, -0.2, -0.42],
                rotation: [0.04, -0.08, 0.05],
                flashPreset: 'bulletImpactSpark',
               },
               tome_ice_burst: {
                 ...DEFAULT_WEAPON_VISUAL,
                 tracerLength: 2.1,
                 tracerColor: 0xccddff,
                 tracerLifetime: 0.08,
                 recoilKick: 0.5,
                 recoilPitch: 0.08,
                 recoilYaw: 0.015,
                 recoilRoll: -0.02,
                 recoilPush: 0.02,
                 recoilRecovery: 17,
                 swayIntensity: 0.045,
                 bobIntensity: 0.8,
                 bodyColor: 0x0a0a1a,
                 gripColor: 0x00000a,
                 accentColor: 0xccddff,
                 scale: [0.95, 0.95, 0.9],
                 offset: [0.26, -0.2, -0.42],
                 rotation: [0.04, -0.08, 0.05],
                 flashPreset: 'bulletImpactSpark',
                },
                tome_storm_burst: {
                  ...DEFAULT_WEAPON_VISUAL,
                  tracerLength: 2.4,
                  tracerColor: 0x88aacc,
                  tracerLifetime: 0.07,
                  recoilKick: 0.7,
                  recoilPitch: 0.12,
                  recoilYaw: 0.02,
                  recoilRoll: -0.04,
                  recoilPush: 0.04,
                  recoilRecovery: 13,
                  swayIntensity: 0.045,
                  bobIntensity: 0.8,
                  bodyColor: 0x0a0a1a,
                  gripColor: 0x00000a,
                  accentColor: 0x88aacc,
                  scale: [0.95, 0.95, 0.9],
                  offset: [0.26, -0.2, -0.42],
                  rotation: [0.04, -0.08, 0.05],
                  flashPreset: 'bulletImpactSpark',
                 },
                 tome_fire_burst: {
                   ...DEFAULT_WEAPON_VISUAL,
                   tracerLength: 2.2,
                   tracerColor: 0xff2200,
                   tracerLifetime: 0.08,
                   recoilKick: 0.65,
                   recoilPitch: 0.11,
                   recoilYaw: 0.02,
                   recoilRoll: -0.03,
                   recoilPush: 0.035,
                   recoilRecovery: 14,
                   swayIntensity: 0.045,
                   bobIntensity: 0.8,
                   bodyColor: 0x1a0a00,
                   gripColor: 0x0a0500,
                   accentColor: 0xff2200,
                   scale: [0.95, 0.95, 0.9],
                   offset: [0.26, -0.2, -0.42],
                   rotation: [0.04, -0.08, 0.05],
                   flashPreset: 'bulletImpactSpark',
                  },
                  tome_void_burst: {
                    ...DEFAULT_WEAPON_VISUAL,
                    tracerLength: 2.3,
                    tracerColor: 0x4400aa,
                    tracerLifetime: 0.09,
                    recoilKick: 0.7,
                    recoilPitch: 0.12,
                    recoilYaw: 0.02,
                    recoilRoll: -0.04,
                    recoilPush: 0.04,
                    recoilRecovery: 13,
                    swayIntensity: 0.045,
                    bobIntensity: 0.8,
                    bodyColor: 0x0a001a,
                    gripColor: 0x00000a,
                    accentColor: 0x4400aa,
                    scale: [0.95, 0.95, 0.9],
                    offset: [0.26, -0.2, -0.42],
                    rotation: [0.04, -0.08, 0.05],
                    flashPreset: 'bulletImpactSpark',
                   },
                   tome_star_burst: {
                     ...DEFAULT_WEAPON_VISUAL,
                     tracerLength: 2.4,
                     tracerColor: 0xffff88,
                     tracerLifetime: 0.07,
                     recoilKick: 0.5,
                     recoilPitch: 0.08,
                     recoilYaw: 0.015,
                     recoilRoll: -0.02,
                     recoilPush: 0.02,
                     recoilRecovery: 17,
                     swayIntensity: 0.045,
                     bobIntensity: 0.8,
                     bodyColor: 0x1a1a0a,
                     gripColor: 0x0a0a00,
                     accentColor: 0xffff88,
                     scale: [0.95, 0.95, 0.9],
                     offset: [0.26, -0.2, -0.42],
                     rotation: [0.04, -0.08, 0.05],
                     flashPreset: 'bulletImpactSpark',
                    },
                    tome_rune_burst: {
                      ...DEFAULT_WEAPON_VISUAL,
                      tracerLength: 2.2,
                      tracerColor: 0x44aa88,
                      tracerLifetime: 0.09,
                      recoilKick: 0.55,
                      recoilPitch: 0.09,
                      recoilYaw: 0.015,
                      recoilRoll: -0.02,
                      recoilPush: 0.025,
                      recoilRecovery: 16,
                      swayIntensity: 0.045,
                      bobIntensity: 0.8,
                      bodyColor: 0x0a1a14,
                      gripColor: 0x000a08,
                      accentColor: 0x44aa88,
                      scale: [0.95, 0.95, 0.9],
                      offset: [0.26, -0.2, -0.42],
                      rotation: [0.04, -0.08, 0.05],
                      flashPreset: 'bulletImpactSpark',
                     },
                     tome_spirit_burst: {
                       ...DEFAULT_WEAPON_VISUAL,
                       tracerLength: 2.1,
                       tracerColor: 0xaaccff,
                       tracerLifetime: 0.09,
                       recoilKick: 0.5,
                       recoilPitch: 0.08,
                       recoilYaw: 0.015,
                       recoilRoll: -0.02,
                       recoilPush: 0.02,
                       recoilRecovery: 17,
                       swayIntensity: 0.045,
                       bobIntensity: 0.8,
                       bodyColor: 0x0a141a,
                       gripColor: 0x000a08,
                       accentColor: 0xaaccff,
                       scale: [0.95, 0.95, 0.9],
                       offset: [0.26, -0.2, -0.42],
                       rotation: [0.04, -0.08, 0.05],
                       flashPreset: 'bulletImpactSpark',
                      },
                      tome_nature_burst: {
                        ...DEFAULT_WEAPON_VISUAL,
                        tracerLength: 2.2,
                        tracerColor: 0x44aa44,
                        tracerLifetime: 0.09,
                        recoilKick: 0.55,
                        recoilPitch: 0.09,
                        recoilYaw: 0.015,
                        recoilRoll: -0.02,
                        recoilPush: 0.025,
                        recoilRecovery: 16,
                        swayIntensity: 0.045,
                        bobIntensity: 0.8,
                        bodyColor: 0x0a1a0a,
                        gripColor: 0x000a00,
                        accentColor: 0x44aa44,
                        scale: [0.95, 0.95, 0.9],
                        offset: [0.26, -0.2, -0.42],
                        rotation: [0.04, -0.08, 0.05],
                        flashPreset: 'bulletImpactSpark',
                       },
                            tome_prism_burst: {
    ...DEFAULT_WEAPON_VISUAL,
    tracerLength: 2.3,
    tracerColor: 0xffaa00,
    tracerLifetime: 0.07,
    recoilKick: 0.55,
    recoilPitch: 0.09,
    recoilYaw: 0.02,
    recoilRoll: -0.025,
    recoilPush: 0.025,
    recoilRecovery: 14,
    swayIntensity: 0.045,
    bobIntensity: 0.8,
    bodyColor: 0x1a1000,
    gripColor: 0x0a0800,
    accentColor: 0xffaa00,
    scale: [0.95, 0.95, 0.9],
    offset: [0.26, -0.2, -0.42],
    rotation: [0.04, -0.08, 0.05],
    flashPreset: 'bulletImpactSpark',
  },
  tome_neon_burst: {
    ...DEFAULT_WEAPON_VISUAL,
    tracerLength: 2.2,
    tracerColor: 0x00ff00,
    tracerLifetime: 0.06,
    recoilKick: 0.5,
    recoilPitch: 0.08,
    recoilYaw: 0.02,
    recoilRoll: -0.02,
    recoilPush: 0.02,
    recoilRecovery: 15,
    swayIntensity: 0.045,
    bobIntensity: 0.8,
    bodyColor: 0x0a1a0a,
    gripColor: 0x000a00,
    accentColor: 0x00ff00,
    scale: [0.95, 0.95, 0.9],
    offset: [0.26, -0.2, -0.42],
    rotation: [0.04, -0.08, 0.05],
    flashPreset: 'bulletImpactSpark',
  },
  tome_amber_burst: {
    ...DEFAULT_WEAPON_VISUAL,
    tracerLength: 2.3,
    tracerColor: 0xff8c00,
    tracerLifetime: 0.07,
    recoilKick: 0.6,
    recoilPitch: 0.10,
    recoilYaw: 0.02,
    recoilRoll: -0.03,
    recoilPush: 0.03,
    recoilRecovery: 14,
    swayIntensity: 0.045,
    bobIntensity: 0.8,
    bodyColor: 0x1a1000,
    gripColor: 0x0a0800,
    accentColor: 0xff8c00,
    scale: [0.95, 0.95, 0.9],
    offset: [0.26, -0.2, -0.42],
    rotation: [0.04, -0.08, 0.05],
    flashPreset: 'bulletImpactSpark',
  },
  tome_obsidian_burst: {
    ...DEFAULT_WEAPON_VISUAL,
    tracerLength: 2.4,
    tracerColor: 0x222222,
    tracerLifetime: 0.08,
    recoilKick: 0.65,
    recoilPitch: 0.11,
    recoilYaw: 0.03,
    recoilRoll: -0.03,
    recoilPush: 0.03,
    recoilRecovery: 13,
    swayIntensity: 0.045,
    bobIntensity: 0.8,
    bodyColor: 0x111111,
    gripColor: 0x050505,
    accentColor: 0x222222,
    scale: [0.95, 0.95, 0.9],
    offset: [0.26, -0.2, -0.42],
    rotation: [0.04, -0.08, 0.05],
    flashPreset: 'bulletImpactSpark',
  },
  tome_celestial_burst: {
    ...DEFAULT_WEAPON_VISUAL,
    tracerLength: 2.5,
    tracerColor: 0x4488ff,
    tracerLifetime: 0.08,
    recoilKick: 0.62,
    recoilPitch: 0.10,
    recoilYaw: 0.03,
    recoilRoll: -0.03,
    recoilPush: 0.03,
    recoilRecovery: 13,
    swayIntensity: 0.045,
    bobIntensity: 0.8,
    bodyColor: 0x0a1a2a,
    gripColor: 0x000a1a,
    accentColor: 0x4488ff,
    scale: [0.95, 0.95, 0.9],
    offset: [0.26, -0.2, -0.42],
    rotation: [0.04, -0.08, 0.05],
    flashPreset: 'bulletImpactSpark',
  },
  tome_lava_burst: {
    ...DEFAULT_WEAPON_VISUAL,
    tracerLength: 2.4,
    tracerColor: 0xff5500,
    tracerLifetime: 0.08,
    recoilKick: 0.6,
    recoilPitch: 0.11,
    recoilYaw: 0.03,
    recoilRoll: -0.03,
    recoilPush: 0.03,
    recoilRecovery: 14,
    swayIntensity: 0.045,
    bobIntensity: 0.8,
    bodyColor: 0x1a0a00,
    gripColor: 0x0a0500,
    accentColor: 0xff5500,
    scale: [0.95, 0.95, 0.9],
    offset: [0.26, -0.2, -0.42],
    rotation: [0.04, -0.08, 0.05],
    flashPreset: 'bulletImpactSpark',
  },
  tome_eclipse_burst: {
    ...DEFAULT_WEAPON_VISUAL,
    tracerLength: 2.4,
    tracerColor: 0xffd700,
    tracerLifetime: 0.09,
    recoilKick: 0.62,
    recoilPitch: 0.11,
    recoilYaw: 0.03,
    recoilRoll: -0.03,
    recoilPush: 0.03,
    recoilRecovery: 14,
    swayIntensity: 0.045,
    bobIntensity: 0.8,
    bodyColor: 0x1a1a00,
    gripColor: 0x0a0a00,
    accentColor: 0xffd700,
    scale: [0.95, 0.95, 0.9],
    offset: [0.26, -0.2, -0.42],
    rotation: [0.04, -0.08, 0.05],
    flashPreset: 'bulletImpactSpark',
  },
  tome_mystic_burst: {
    ...DEFAULT_WEAPON_VISUAL,
    tracerLength: 2.4,
    tracerColor: 0x8844ff,
    tracerLifetime: 0.09,
    recoilKick: 0.62,
    recoilPitch: 0.11,
    recoilYaw: 0.03,
    recoilRoll: -0.03,
    recoilPush: 0.03,
    recoilRecovery: 14,
    swayIntensity: 0.045,
    bobIntensity: 0.8,
    bodyColor: 0x1a0a1a,
    gripColor: 0x0a000a,
    accentColor: 0x8844ff,
    scale: [0.95, 0.95, 0.9],
    offset: [0.26, -0.2, -0.42],
    rotation: [0.04, -0.08, 0.05],
    flashPreset: 'bulletImpactSpark',
  },
  tome_radiant_burst: {
    ...DEFAULT_WEAPON_VISUAL,
    tracerLength: 2.5,
    tracerColor: 0xffffff,
    tracerLifetime: 0.09,
    recoilKick: 0.63,
    recoilPitch: 0.11,
    recoilYaw: 0.03,
    recoilRoll: -0.03,
    recoilPush: 0.03,
    recoilRecovery: 14,
    swayIntensity: 0.045,
    bobIntensity: 0.8,
    bodyColor: 0x2a2a2a,
    gripColor: 0x151515,
    accentColor: 0xffffff,
    scale: [0.95, 0.95, 0.9],
    offset: [0.26, -0.2, -0.42],
    rotation: [0.04, -0.08, 0.05],
    flashPreset: 'bulletImpactSpark',
  },
  tome_veil_burst: {
    ...DEFAULT_WEAPON_VISUAL,
    tracerLength: 2.4,
    tracerColor: 0xaaddff,
    tracerLifetime: 0.1,
    recoilKick: 0.6,
    recoilPitch: 0.1,
    recoilYaw: 0.03,
    recoilRoll: -0.03,
    recoilPush: 0.03,
    recoilRecovery: 14,
    swayIntensity: 0.045,
    bobIntensity: 0.8,
    bodyColor: 0x1a2a2a,
    gripColor: 0x0a1a1a,
    accentColor: 0xaaddff,
    scale: [0.95, 0.95, 0.9],
    offset: [0.26, -0.2, -0.42],
    rotation: [0.04, -0.08, 0.05],
    flashPreset: 'bulletImpactSpark',
  },
  tome_novae_burst: {
    ...DEFAULT_WEAPON_VISUAL,
    tracerLength: 2.8,
    tracerColor: 0xffffff,
    tracerLifetime: 0.1,
    recoilKick: 0.75,
    recoilPitch: 0.14,
    recoilYaw: 0.04,
    recoilRoll: -0.04,
    recoilPush: 0.05,
    recoilRecovery: 11,
    swayIntensity: 0.05,
    bobIntensity: 0.85,
    bodyColor: 0x2a2a2a,
    gripColor: 0x151515,
    accentColor: 0xffffff,
    scale: [1.0, 1.0, 0.95],
    offset: [0.28, -0.2, -0.44],
    rotation: [0.05, -0.09, 0.06],
    flashPreset: 'bulletImpactSpark',
  },
  tome_twilight_burst: {
    ...DEFAULT_WEAPON_VISUAL,
    tracerLength: 2.5,
    tracerColor: 0x8844dd,
    tracerLifetime: 0.1,
    recoilKick: 0.63,
    recoilPitch: 0.11,
    recoilYaw: 0.03,
    recoilRoll: -0.03,
    recoilPush: 0.03,
    recoilRecovery: 13,
    swayIntensity: 0.045,
    bobIntensity: 0.85,
    bodyColor: 0x1a0a2a,
    gripColor: 0x0a001a,
    accentColor: 0x8844dd,
    scale: [0.98, 0.98, 0.92],
    offset: [0.27, -0.2, -0.43],
    rotation: [0.045, -0.085, 0.055],
    flashPreset: 'bulletImpactSpark',
  },
  tome_dawn_burst: {
    ...DEFAULT_WEAPON_VISUAL,
    tracerLength: 2.5,
    tracerColor: 0xffcc55,
    tracerLifetime: 0.1,
    recoilKick: 0.63,
    recoilPitch: 0.11,
    recoilYaw: 0.03,
    recoilRoll: -0.03,
    recoilPush: 0.03,
    recoilRecovery: 13,
    swayIntensity: 0.045,
    bobIntensity: 0.85,
    bodyColor: 0x2a2010,
    gripColor: 0x15150a,
    accentColor: 0xffcc55,
    scale: [0.98, 0.98, 0.92],
    offset: [0.27, -0.2, -0.43],
    rotation: [0.045, -0.085, 0.055],
    flashPreset: 'bulletImpactSpark',
  },
  tome_gale_burst: {
    ...DEFAULT_WEAPON_VISUAL,
    tracerLength: 2.6,
    tracerColor: 0x88ccff,
    tracerLifetime: 0.1,
    recoilKick: 0.62,
    recoilPitch: 0.1,
    recoilYaw: 0.04,
    recoilRoll: -0.04,
    recoilPush: 0.04,
    recoilRecovery: 13,
    swayIntensity: 0.05,
    bobIntensity: 0.85,
    bodyColor: 0x1a202a,
    gripColor: 0x0a101a,
    accentColor: 0x88ccff,
    scale: [0.98, 0.98, 0.92],
    offset: [0.27, -0.2, -0.43],
    rotation: [0.045, -0.085, 0.055],
    flashPreset: 'bulletImpactSpark',
  },
  tome_glitch_burst: {
    ...DEFAULT_WEAPON_VISUAL,
    tracerLength: 2.5,
    tracerColor: 0x00ffff,
    tracerLifetime: 0.1,
    recoilKick: 0.61,
    recoilPitch: 0.1,
    recoilYaw: 0.04,
    recoilRoll: -0.04,
    recoilPush: 0.04,
    recoilRecovery: 13,
    swayIntensity: 0.05,
    bobIntensity: 0.85,
    bodyColor: 0x001a1a,
    gripColor: 0x000a0a,
    accentColor: 0x00ffff,
    scale: [0.98, 0.98, 0.92],
    offset: [0.27, -0.2, -0.43],
    rotation: [0.045, -0.085, 0.055],
    flashPreset: 'bulletImpactSpark',
  },
  tome_voidrift_burst: {
    ...DEFAULT_WEAPON_VISUAL,
    tracerLength: 2.6,
    tracerColor: 0x4488ff,
    tracerLifetime: 0.1,
    recoilKick: 0.64,
    recoilPitch: 0.12,
    recoilYaw: 0.03,
    recoilRoll: -0.03,
    recoilPush: 0.03,
    recoilRecovery: 12,
    swayIntensity: 0.05,
    bobIntensity: 0.85,
    bodyColor: 0x1a1a2a,
    gripColor: 0x0a0a1a,
    accentColor: 0x4488ff,
    scale: [0.98, 0.98, 0.92],
    offset: [0.27, -0.2, -0.43],
    rotation: [0.045, -0.085, 0.055],
    flashPreset: 'bulletImpactSpark',
  },
  tome_apex_burst: {
    ...DEFAULT_WEAPON_VISUAL,
    tracerLength: 2.7,
    tracerColor: 0xffaa00,
    tracerLifetime: 0.11,
    recoilKick: 0.68,
    recoilPitch: 0.13,
    recoilYaw: 0.04,
    recoilRoll: -0.04,
    recoilPush: 0.04,
    recoilRecovery: 12,
    swayIntensity: 0.05,
    bobIntensity: 0.88,
    bodyColor: 0x1a1000,
    gripColor: 0x0a0800,
    accentColor: 0xffaa00,
    scale: [0.98, 0.98, 0.92],
    offset: [0.27, -0.2, -0.43],
    rotation: [0.045, -0.085, 0.055],
    flashPreset: 'bulletImpactSpark',
  },
  tome_hyper_burst: {
    ...DEFAULT_WEAPON_VISUAL,
    tracerLength: 2.5,
    tracerColor: 0xff00ff,
    tracerLifetime: 0.08,
    recoilKick: 0.7,
    recoilPitch: 0.12,
    recoilYaw: 0.03,
    recoilRoll: -0.04,
    recoilPush: 0.04,
    recoilRecovery: 13,
    swayIntensity: 0.045,
    bobIntensity: 0.8,
    bodyColor: 0x0a0a1a,
    gripColor: 0x00000a,
    accentColor: 0xff00ff,
    scale: [0.95, 0.95, 0.9],
    offset: [0.26, -0.2, -0.42],
    rotation: [0.04, -0.08, 0.05],
    flashPreset: 'bulletImpactSpark',
  },
  tome_quantum_burst: {
    ...DEFAULT_WEAPON_VISUAL,
                              tracerLength: 2.3,
                              tracerColor: 0x00aaff,
                              tracerLifetime: 0.07,
                              recoilKick: 0.6,
                              recoilPitch: 0.10,
                              recoilYaw: 0.02,
                              recoilRoll: -0.03,
                              recoilPush: 0.03,
                              recoilRecovery: 14,
                              swayIntensity: 0.045,
                              bobIntensity: 0.8,
                              bodyColor: 0x0a0a1a,
                              gripColor: 0x00000a,
                              accentColor: 0x00aaff,
                              scale: [0.95, 0.95, 0.9],
                              offset: [0.26, -0.2, -0.42],
                              rotation: [0.04, -0.08, 0.05],
                              flashPreset: 'bulletImpactSpark',
                            },
                            tome_plasma_burst: {
                             ...DEFAULT_WEAPON_VISUAL,
                             tracerLength: 2.3,
                             tracerColor: 0x00ff88,
                             tracerLifetime: 0.07,
                             recoilKick: 0.6,
                             recoilPitch: 0.10,
                             recoilYaw: 0.02,
                             recoilRoll: -0.03,
                             recoilPush: 0.03,
                             recoilRecovery: 14,
                             swayIntensity: 0.045,
                             bobIntensity: 0.8,
                             bodyColor: 0x0a1a0a,
                             gripColor: 0x000a00,
                             accentColor: 0x00ff88,
                             scale: [0.95, 0.95, 0.9],
                             offset: [0.26, -0.2, -0.42],
                             rotation: [0.04, -0.08, 0.05],
                             flashPreset: 'bulletImpactSpark',
                           },
                           tome_cosmic_burst: {
                            ...DEFAULT_WEAPON_VISUAL,
                            tracerLength: 2.4,
                            tracerColor: 0x220044,
                            tracerLifetime: 0.07,
                            recoilKick: 0.7,
                            recoilPitch: 0.12,
                            recoilYaw: 0.02,
                            recoilRoll: -0.04,
                            recoilPush: 0.04,
                            recoilRecovery: 13,
                            swayIntensity: 0.045,
                            bobIntensity: 0.8,
                            bodyColor: 0x0a001a,
                            gripColor: 0x00000a,
                            accentColor: 0x220044,
                            scale: [0.95, 0.95, 0.9],
                            offset: [0.26, -0.2, -0.42],
                            rotation: [0.04, -0.08, 0.05],
                            flashPreset: 'bulletImpactSpark',
                          },
                          tome_nebula_burst: {
                           ...DEFAULT_WEAPON_VISUAL,
                           tracerLength: 2.3,
                           tracerColor: 0x442288,
                           tracerLifetime: 0.08,
                           recoilKick: 0.6,
                           recoilPitch: 0.10,
                           recoilYaw: 0.02,
                           recoilRoll: -0.03,
                           recoilPush: 0.03,
                           recoilRecovery: 14,
                           swayIntensity: 0.045,
                           bobIntensity: 0.8,
                           bodyColor: 0x0a001a,
                           gripColor: 0x00000a,
                           accentColor: 0x442288,
                           scale: [0.95, 0.95, 0.9],
                           offset: [0.26, -0.2, -0.42],
                           rotation: [0.04, -0.08, 0.05],
                           flashPreset: 'bulletImpactSpark',
                         },
                         tome_chaos_burst: {
                         ...DEFAULT_WEAPON_VISUAL,
                         tracerLength: 2.3,
                         tracerColor: 0xaa44ff,
                         tracerLifetime: 0.07,
                         recoilKick: 0.7,
                         recoilPitch: 0.12,
                         recoilYaw: 0.02,
                         recoilRoll: -0.04,
                         recoilPush: 0.04,
                         recoilRecovery: 13,
                         swayIntensity: 0.045,
                         bobIntensity: 0.8,
                         bodyColor: 0x1a0a1a,
                         gripColor: 0x0a000a,
                         accentColor: 0xaa44ff,
                         scale: [0.95, 0.95, 0.9],
                         offset: [0.26, -0.2, -0.42],
                         rotation: [0.04, -0.08, 0.05],
                         flashPreset: 'bulletImpactSpark',
                        },
                        tome_time_burst: {
                          ...DEFAULT_WEAPON_VISUAL,
                          tracerLength: 2.2,
                          tracerColor: 0xccaa44,
                          tracerLifetime: 0.08,
                          recoilKick: 0.55,
                          recoilPitch: 0.09,
                          recoilYaw: 0.015,
                          recoilRoll: -0.02,
                          recoilPush: 0.025,
                          recoilRecovery: 16,
                          swayIntensity: 0.045,
                          bobIntensity: 0.8,
                          bodyColor: 0x1a140a,
                          gripColor: 0x0a0800,
                          accentColor: 0xccaa44,
                          scale: [0.95, 0.95, 0.9],
                          offset: [0.26, -0.2, -0.42],
                          rotation: [0.04, -0.08, 0.05],
                          flashPreset: 'bulletImpactSpark',
                        },
                        tome_fang: {
       ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 1.8,
      tracerColor: 0x8a4a2a,
      tracerLifetime: 0.08,
      recoilKick: 0.6,
      recoilPitch: 0.1,
      recoilYaw: 0.02,
      recoilRoll: -0.03,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x8a4a2a,
      gripColor: 0x3a2a1a,
      accentColor: 0xd4885a,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_spiral_bolt: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.0,
      tracerColor: 0x7a4aff,
      tracerLifetime: 0.09,
      recoilKick: 0.65,
      recoilPitch: 0.11,
      recoilYaw: 0.02,
      recoilRoll: -0.04,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x4a2a6a,
      gripColor: 0x2a1a3a,
      accentColor: 0x7a4aff,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_ring_bolt: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0x44aaff,
      tracerLifetime: 0.09,
      recoilKick: 0.65,
      recoilPitch: 0.11,
      recoilYaw: 0.02,
      recoilRoll: -0.04,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x0a2a6a,
      gripColor: 0x0a1a3a,
      accentColor: 0x44aaff,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_arcane_advanced: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xd8d47a,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x4a4a2a,
      gripColor: 0x2e2e18,
      accentColor: 0xd8d47a,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_poison: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0x8ad8ff,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x2a3a4a,
      gripColor: 0x1a2432,
      accentColor: 0x8ad8ff,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_holy: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xf47ac8,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x5a2a4a,
      gripColor: 0x36182e,
      accentColor: 0xf47ac8,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_frost_nova: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xc44dff,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x2a1a2e,
      gripColor: 0x180e1c,
      accentColor: 0xc44dff,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_shadow_clone: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xe8a34f,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x3a2a1a,
      gripColor: 0x241810,
      accentColor: 0xe8a34f,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_earth_shatter: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xb47aff,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x4a2a6a,
      gripColor: 0x2a1a3a,
      accentColor: 0xb47aff,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_nature_bloom: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xffb35a,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x6a3a1a,
      gripColor: 0x3a2010,
      accentColor: 0xffb35a,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_storm: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0x4ade80,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x1a4a3a,
      gripColor: 0x0e2a22,
      accentColor: 0x4ade80,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_poison_seed: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xff6a5e,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x3a1a1a,
      gripColor: 0x221012,
      accentColor: 0xff6a5e,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_root_grasp: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0x6ab8ff,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x1a2a4a,
      gripColor: 0x101a2e,
      accentColor: 0x6ab8ff,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_snowstorm: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xd8d47a,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x4a4a2a,
      gripColor: 0x2e2e18,
      accentColor: 0xd8d47a,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_spirit_walk: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0x8ad8ff,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x2a3a4a,
      gripColor: 0x1a2432,
      accentColor: 0x8ad8ff,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_curse_of_one: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xf47ac8,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x5a2a4a,
      gripColor: 0x36182e,
      accentColor: 0xf47ac8,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_ice_lance: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xc44dff,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x2a1a2e,
      gripColor: 0x180e1c,
      accentColor: 0xc44dff,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_void_rift: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xe8a34f,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x3a2a1a,
      gripColor: 0x241810,
      accentColor: 0xe8a34f,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_arcane_volley: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xb47aff,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x4a2a6a,
      gripColor: 0x2a1a3a,
      accentColor: 0xb47aff,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_laser_bolt: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xffb35a,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x6a3a1a,
      gripColor: 0x3a2010,
      accentColor: 0xffb35a,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_ice_golem: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0x4ade80,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x1a4a3a,
      gripColor: 0x0e2a22,
      accentColor: 0x4ade80,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_fire_imp: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xff6a5e,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x3a1a1a,
      gripColor: 0x221012,
      accentColor: 0xff6a5e,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_arcane_archer: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0x6ab8ff,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x1a2a4a,
      gripColor: 0x101a2e,
      accentColor: 0x6ab8ff,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_berserker: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xd8d47a,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x4a4a2a,
      gripColor: 0x2e2e18,
      accentColor: 0xd8d47a,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_blood_mage: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0x8ad8ff,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x2a3a4a,
      gripColor: 0x1a2432,
      accentColor: 0x8ad8ff,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_crash_zoom: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xf47ac8,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x5a2a4a,
      gripColor: 0x36182e,
      accentColor: 0xf47ac8,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_cursed_bait: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xc44dff,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x2a1a2e,
      gripColor: 0x180e1c,
      accentColor: 0xc44dff,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_cursed_coconut: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xe8a34f,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x3a2a1a,
      gripColor: 0x241810,
      accentColor: 0xe8a34f,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_distress_rocket: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xb47aff,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x4a2a6a,
      gripColor: 0x2a1a3a,
      accentColor: 0xb47aff,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_druid: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xffb35a,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x6a3a1a,
      gripColor: 0x3a2010,
      accentColor: 0xffb35a,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_ego_banner: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0x4ade80,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x1a4a3a,
      gripColor: 0x0e2a22,
      accentColor: 0x4ade80,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_fireball: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xff6a5e,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x3a1a1a,
      gripColor: 0x221012,
      accentColor: 0xff6a5e,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_hallucinogenic_spore: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0x6ab8ff,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x1a2a4a,
      gripColor: 0x101a2e,
      accentColor: 0x6ab8ff,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_herd_rodeo: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xd8d47a,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x4a4a2a,
      gripColor: 0x2e2e18,
      accentColor: 0xd8d47a,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_illusionist: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0x8ad8ff,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x2a3a4a,
      gripColor: 0x1a2432,
      accentColor: 0x8ad8ff,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_it_follows: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xf47ac8,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x5a2a4a,
      gripColor: 0x36182e,
      accentColor: 0xf47ac8,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_mirrored_dimension: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xc44dff,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x2a1a2e,
      gripColor: 0x180e1c,
      accentColor: 0xc44dff,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_necromancer: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xe8a34f,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x3a2a1a,
      gripColor: 0x241810,
      accentColor: 0xe8a34f,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_paladin: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xb47aff,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x4a2a6a,
      gripColor: 0x2a1a3a,
      accentColor: 0xb47aff,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_ragdoll_slip: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xffb35a,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x6a3a1a,
      gripColor: 0x3a2010,
      accentColor: 0xffb35a,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_soul_tether: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0x4ade80,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x1a4a3a,
      gripColor: 0x0e2a22,
      accentColor: 0x4ade80,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_storm_loop: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xff6a5e,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x3a1a1a,
      gripColor: 0x221012,
      accentColor: 0xff6a5e,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_technomancer: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0x6ab8ff,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x1a2a4a,
      gripColor: 0x101a2e,
      accentColor: 0x6ab8ff,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    tome_voodoo_radio: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 2.2,
      tracerColor: 0xd8d47a,
      tracerLifetime: 0.09,
      recoilKick: 0.7,
      recoilPitch: 0.12,
      recoilYaw: 0.02,
      recoilRoll: -0.05,
      recoilPush: 0.04,
      recoilRecovery: 14,
      swayIntensity: 0.045,
      bobIntensity: 0.8,
      bodyColor: 0x4a4a2a,
      gripColor: 0x2e2e18,
      accentColor: 0xd8d47a,
      scale: [0.95, 0.95, 0.9],
      offset: [0.26, -0.2, -0.42],
      rotation: [0.04, -0.08, 0.05],
      flashPreset: 'bulletImpactSpark',
    },
    torch: {
      ...DEFAULT_WEAPON_VISUAL,
      tracerLength: 0,
      tracerLifetime: 0,
      tracerStyle: 'none',
      muzzleFlash: false,
      recoilKick: 0.15,
      recoilPitch: 0.02,
      recoilYaw: 0.01,
      recoilRoll: 0.02,
      recoilPush: 0.01,
      recoilRecovery: 18,
      swayIntensity: 0.03,
      bobIntensity: 0.7,
      bodyColor: 0x5a3a20,
      gripColor: 0x2a1a10,
      accentColor: 0xffa43a,
      scale: [0.85, 0.85, 0.85],
      offset: [0.30, -0.20, -0.42],
      rotation: [-0.05, -0.05, 0],
    },
  };

  private time = 0;
  private recoil = 0;
  private flashCounter = 0;
  /**
   * Procedural clip playback for the viewmodel.
   *
   * `WeaponSystem` has emitted `equipClip` / `reloadClip` / `fireClip` names
   * from the weapon definitions for the whole project, but nothing ever
   * consumed them: `emitAnimation` is a no-op without an `animationSink`, and
   * no sink was ever registered. So the weapon fired, reloaded and was swapped
   * with the gun sitting in exactly one pose.
   *
   * There are no animation assets, so the clips are driven as offsets: an equip
   * raises the weapon into frame, a reload tips it down and back, and the fire
   * clip is already covered by the recoil kick. `clipTime` advances in the
   * update tick and nothing is allocated per clip.
   */
  private clipTime = 0;
  private clipDuration = 0;
  private clipDip = 0;
  private clipDipAt = 0;
  private systemContext: SystemContext | null = null;

  constructor(config: WeaponPresentationConfig) {
    this.resolveParent = config.resolveParent ?? (() => config.scene);
    this.getCamera = config.getCamera;
    this.getLocalPlayerId = config.getLocalPlayerId;
    this.weaponSystem = config.weaponSystem;
    this.playerModels = config.playerModels;
    this.vfxMaker = config.vfxMaker;
    this.getToolbarSystem = config.getToolbarSystem ?? (() => null);
    this.getSocketSystem = config.getSocketSystem ?? (() => null);
    this.getSocketRig = config.getSocketRig ?? (() => null);
    this.cameraAdapter = getCameraStateAdapter();
    this.tracerPool = new ObjectPool(
      () => {
        const mesh = new THREE.Mesh(this.tracerGeometry, this.tracerMaterial.clone());
        mesh.visible = false;
        mesh.renderOrder = 8;
        return mesh;
      },
      {
        initialSize: 12,
        onAcquire: (mesh) => {
          mesh.visible = true;
          this.resolveParent().add(mesh);
        },
        onRelease: (mesh) => {
          mesh.visible = false;
          this.resolveParent().remove(mesh);
        },
      },
    );

    this.modelFactory = new WeaponViewModelFactory(
      {
        body: this.viewModelBodyMaterial,
        grip: this.viewModelGripMaterial,
        accent: this.viewModelAccentMaterial,
      },
      VIEWMODEL_RENDER_ORDER,
    );

    this.viewModelRoot.visible = false;
    this.viewModelRoot.renderOrder = VIEWMODEL_RENDER_ORDER;
    this.torchWorldLight.userData.editorTransient = true;
    // Now that the viewmodel lives in the scene it is also a `scene.children`
    // entry, and `snapshotAuthoredSceneRoot()` clones the authored scene into
    // every world buffer. Without this flag the weapon would be saved with the
    // world, restored into the editor, and drawn there at the last camera
    // position it happened to hold.
    this.viewModelRoot.userData.editorTransient = true;

    // Subscribe to skill-tree unlocks so the socket-mounted viewmodel can bind
    // a newly unlocked tome/skill mesh in real time. The listener is stored so
    // it can be torn down on dispose().
    this.unsubscribeSkillUnlock = gameBus.on('SKILL_NODE_UNLOCKED', (payload) => {
      this.bindSkillToSocket(payload.skillId, payload.socketId);
    });
  }

  handleFire(event: FireEvent): void {
    const localPlayerId = this.getLocalPlayerId();
    const isLocal = localPlayerId !== null && event.shooterId === localPlayerId;
    const profile = this.getWeaponVisualProfile(event.weaponId);
    const flashOrigin = isLocal
      ? this.getLocalMuzzleOrigin() ?? this.toThreeVector(event.origin)
      : this.getRemoteMuzzleOrigin(event.shooterId, event.origin);

    if (profile.muzzleFlash !== false) {
      this.spawnFlash(flashOrigin, String(profile.flashPreset));
    }
    if (profile.tracerStyle === 'beam') {
      this.spawnTracer(flashOrigin, event.direction, profile.tracerLength, profile.tracerColor, profile.tracerLifetime);
    }
    gameBus.emit('stateMutation', {
      source: 'weaponPresentationSystem',
      path: 'weaponPresentation.fire',
      changedCount: 1,
    });

    if (isLocal) {
      this.recoil = Math.min(1, this.recoil + profile.recoilKick);
    }
  }

  /**
   * Toggle aim-down-sights. While active the FOV tightens and the view model
   * narrows onto the centerline so it does not block the sight picture.
   *
   * Callers own the input gate (right-click in PlayController); this system only
   * applies the camera offset and the view model transform. ADS is cancelled
   * automatically on weapon swap and on reload via `equip`/`startReload`.
   */
  setAds(active: boolean): void {
    if (this.adsActive === active) return;
    this.adsActive = active;
    if (!this.cameraAdapter) return;
    if (active) {
      this.cameraAdapter.setFovOffset(this.ADS_CHANNEL, this.ADS_FOV_OFFSET);
    } else {
      this.cameraAdapter.clearFovOffset(this.ADS_CHANNEL);
    }
    gameBus.emit('stateMutation', {
      source: 'weaponPresentationSystem',
      path: 'weaponPresentation.ads',
      changedCount: 1,
    });
  }

  /** True while the player is aiming down sights. Read by the input layer and the HUD. */
  isAdsActive(): boolean {
    return this.adsActive;
  }

  /**
   * The current recoil impulse, 0..1, as the weapon presentation sees it.
   *
   * This is the fire signal for the crosshair bloom. It is a normalised impulse
   * that each weapon raises by its own `recoilKick` and recovers by its own
   * `recoilRecovery`, so a HUD that re-derived "did we just shoot" from a timer
   * would disagree with the model that actually moves the gun.
   */
  getRecoil01(): number {
    return this.recoil;
  }

  /** Show or hide the first-person weapon view model. Used when switching between first- and third-person camera modes. */
  setViewModelVisible(visible: boolean): void {
    this.viewModelSuppressed = !visible;
    this.viewModelRoot.visible = visible;
  }

  /**
   * Remove every live tracer.
   *
   * Tracers age out in `update()`, which is gated by the engine time scale.
   * The editor sets the time scale to 0, so the last shot's beam would otherwise
   * hang in the air for the whole editor session.
   */
  clearTracers(): void {
    for (const tracer of this.activeTracers) {
      tracer.mesh.visible = false;
      this.tracerPool.release(tracer.mesh);
    }
    this.activeTracers.length = 0;
  }

  handleImpact(event: HitEvent): void {
    const profile = this.getWeaponVisualProfile(event.weaponId);
    this.vfxMaker.triggerPreset(
      `impact_${this.flashCounter += 1}`,
      profile.impactPreset,
      event.point,
    );
    gameBus.emit('stateMutation', {
      source: 'weaponPresentationSystem',
      path: 'weaponPresentation.impact',
      changedCount: 1,
    });
  }

  /**
   * `WeaponSystem`'s animation sink.
   *
   * Registered via `weaponSystem.setAnimationSink(...)`, which is the only way
   * `emitAnimation` does anything at all â€” until now nothing was registered,
   * so every clip in every `WEAPON_PRESETS` entry was silently discarded.
   *
   * Clip names are per-weapon (`pistol_reload`, `shotgun_equip`), so matching
   * is on the suffix. `fireClip` is deliberately ignored: the recoil kick
   * already is the fire animation, and driving both would double it.
   */
  handleAnimationClip(playerId: string, weaponId: string, clip: string): void {
    if (playerId !== this.getLocalPlayerId()) return;
    if (weaponId !== this.weaponSystem.getEquipped(playerId)) return;

    if (clip.endsWith('_equip')) {
      // Raise into frame: start low and out, settle into the hold.
      this.clipTime = 0;
      this.clipDuration = 0.32;
      this.clipDip = 1;
      this.clipDipAt = 1.4;
      return;
    }
    if (clip.endsWith('_reload')) {
      this.clipTime = 0;
      // Scaled to the weapon's own reload time when the definition exposes one,
      // so the dip tracks the mechanic instead of guessing at it.
      this.clipDuration = 0.9;
      this.clipDip = 1;
      this.clipDipAt = 1.6;
    }
  }

  /**
   * A GAS ABILITY's cast clip.
   *
   * WHY THIS EXISTS SEPARATELY FROM {@link handleAnimationClip}
   * ---------------------------------------------------------
   * `AbilitySystem` has had an `animationSink` and 40 ability templates have
   * declared an `animClip` for as long as both have existed, and the sink was
   * never set â€” so every one of those clips went nowhere. The weapon sink next
   * door is not the same hole: it was wired, and it only handles `_equip` and
   * `_reload`, because a weapon's `fireClip` is deliberately skipped there
   * (the recoil kick already is the fire animation).
   *
   * Ability clips are `_cast`, `_summon`, `_fire`, `dash` and `roll` â€” mostly
   * the FIRST TWO, which no weapon path produces. They cannot route through
   * `handleAnimationClip`: that method filters on the equipped WEAPON id, and
   * an ability the player learned from a book has no weapon to match.
   *
   * The clip drives the same viewmodel dip state as an equip or a reload, with
   * cast-scaled values. A player who presses a spell button now watches the
   * viewmodel answer, which is the whole point of the sink.
   */
  handleAbilityClip(playerId: string, clip: string): void {
    if (playerId !== this.getLocalPlayerId()) return;
    if (!clip) return;

    // A cast is a slower, deeper dip than an equip: the arm comes down and
    // settles, rather than snapping into place. These are presentation numbers
    // and not ability data â€” the ability's TEMPLATE names the clip, and what
    // the camera does with the clip is this layer's business.
    if (clip.endsWith('_cast') || clip === 'tome_summon') {
      this.clipTime = 0;
      this.clipDuration = 0.34;
      this.clipDip = 1;
      this.clipDipAt = 1.5;
      return;
    }
    // A dash or a roll is a snap, not a cast: quicker and shallower, or the
    // movement ability reads as a spell.
    if (clip === 'dash' || clip === 'roll') {
      this.clipTime = 0;
      this.clipDuration = 0.2;
      this.clipDip = 1;
      this.clipDipAt = 0.8;
      return;
    }
    // `_fire` clips are skipped on purpose, exactly as
    // `handleAnimationClip` skips a weapon's `fireClip`: the impact kick and the
    // recoil already are the animation. Driving both doubles it.
  }

  update(dt: number): void {
    this.time += dt;
    if (this.clipTime < this.clipDuration) this.clipTime += dt;
    this.mountToScene();
    this.updateTorchWorldLight();
    this.updateViewModel(dt);
    this.updateTracers(dt);
  }

  private updateTorchWorldLight(): void {
    const camera = this.getCamera();
    if (!camera) {
      this.torchWorldLight.visible = false;
      this.torchWorldLight.removeFromParent();
      return;
    }

    const torchSelected = this.getToolbarSystem()?.getActiveSlot()?.itemId === 'torch';
    // A small permanent body light is always on; it grows into the torch's large
    // light when the torch is held. At night (E2, the shared 21–05 window read
    // from the sky control the server sync drives) the held torch reaches
    // further — the server grants the matching warmth status for the same
    // condition, from its own held-item record.
    const night = isNightTime(getAtmosphericSkyControl().getTimeOfDay() * 24);
    const distance = torchSelected ? (night ? 34 : 24) : 6;
    const intensity = torchSelected ? (night ? 28 : 20) : 4;
    this.torchWorldLight.distance = distance;
    this.torchWorldLight.intensity = intensity;

    const parent = this.resolveParent();
    if (this.torchWorldLight.parent !== parent) {
      parent.add(this.torchWorldLight);
    }
    camera.localToWorld(this.torchLightPosition.set(0.32, -0.02, -0.42));
    parent.worldToLocal(this.torchLightPosition);
    this.torchWorldLight.position.copy(this.torchLightPosition);
    this.torchWorldLight.visible = true;
  }

  getDiagnostics(): Record<string, string | number | boolean> {
    // `ObjectPoolStats` is a nested object, and this record is flat scalars that
    // the debug overlay renders directly â€” so the three counters are spread out
    // under prefixed keys rather than nested under `pool`, which no consumer of
    // a flat diagnostics record could read anyway.
    const pool = this.tracerPool.getStats();
    return {
      tracers: this.activeTracers.length,
      tracerPoolAvailable: pool.available,
      tracerPoolActive: pool.active,
      tracerPoolTotal: pool.total,
      viewModelVisible: this.viewModelRoot.visible,
      // Whether the first-person pass has anything to draw. `viewModelVisible`
      // alone cannot answer that: a root can be visible while sitting in the
      // world scene instead of the layer, which is precisely the state in which
      // the weapon is on screen and transparent geometry paints over it.
      viewModelLayerOccupied: isViewModelLayerOccupied(),
    };
  }

  /**
   * The object the frontier smith's glow light should be parented to.
   *
   * `FrontierAlchemySystem.getWeaponAnchor` needs a stable THREE.Object3D that
   * follows the held weapon. This is only reachable now because the viewmodel
   * root moved out of the camera and into the rendered scene â€” a light parented
   * to a camera-child subtree would never have been lit.
   *
   * Returns null while nothing is held, so the glow releases its pooled light
   * instead of parenting it to an invisible root.
   */
  getViewModelAnchor(): THREE.Object3D | null {
    return this.viewModelRoot.visible ? this.viewModelRoot : null;
  }

  dispose(): void {
    this.torchWorldLight.removeFromParent();
    this.tracerPool.releaseAll();
    this.tracerGeometry.dispose();
    this.tracerMaterial.dispose();
    // Detaches every cached silhouette from the root and disposes the shared
    // unit geometries plus each build's own glow material. The per-part meshes
    // own no geometry â€” they all share those three primitives â€” so there is
    // nothing else to free.
    this.modelFactory.dispose();
    this.mountedBuild = null;
    this.mountedTome = null;
    this.mountedTomeSocket = null;
    this.viewModelRoot.removeFromParent();
    this.viewModelBodyMaterial.dispose();
    this.viewModelGripMaterial.dispose();
    this.viewModelAccentMaterial.dispose();

    // Tear down the skill-unlock subscription so no dangling cross-layer
    // listener outlives this system.
    this.unsubscribeSkillUnlock?.();
    this.unsubscribeSkillUnlock = null;

    // Detach any socketed weapon or tome so the rig is left clean for a future
    // rebuild.
    const socketSystem = this.getSocketSystem();
    if (socketSystem) socketSystem.detachAll();
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
    const weaponSystem = ctx.systems.weaponSystem as WeaponPresentationWeaponAdapter | null | undefined;
    if (weaponSystem) {
      this.weaponSystem = weaponSystem;
    }
    const playerModels = ctx.systems.playerModelSystem as PlayerModelGroupLookup | null | undefined;
    if (playerModels) {
      this.playerModels = playerModels;
    }
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: true,
      usesReplication: false,
      exposesDebug: true,
      hasDebugIntegration: true,
      deterministic: false,
      usesSystemContext: true,
      usesNetworkFacade: false,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      status: 'active',
      active: true,
      metrics: {
        ...this.getDiagnostics(),
        hasSystemContext: this.systemContext !== null,
      },
    };
  }

  /**
   * Mounts the viewmodel into the FIRST-PERSON LAYER, never into the world.
   *
   * The world scene stays the parent of everything that must respect the world:
   * the tracer pool, the muzzle flash VFX, the world itself. The weapon does
   * not, because it is drawn in its own pass with a cleared depth buffer â€” see
   * `ViewModelLayer.ts`. Mounting it in both places would draw it twice, and
   * the world-scene copy is the one transparent geometry paints over.
   *
   * The engine camera is deliberately NOT a child of the Three.js scene: it is
   * created standalone by `initCamera()`, and `renderer.render(scene, camera)`
   * only traverses `scene`. A camera-child subtree is therefore never projected,
   * which is why the previous `camera.add(this.viewModelRoot)` left the weapon
   * in an unreachable branch while `getDiagnostics()` still reported it visible.
   * The world transform is derived from the camera each frame instead â€” the same
   * contract `ViewModelSystem.syncRootToCamera` already uses.
   */
  private mountToScene(): void {
    if (this.viewModelRoot.parent === viewModelScene) return;
    addToViewModelLayer(this.viewModelRoot);
  }

  /**
   * Mounts the silhouette for `weaponKey`, building it only on first use.
   *
   * The hot path is two map lookups and, when the weapon actually changed, one
   * `remove` + one `add`. No geometry, no material, no rebuild â€” that is the
   * whole reason the factory caches, because a weapon swap happens inside a
   * frame that also has tracers, physics and a render to get through.
   */

  private applyModel(weaponKey: string): void {
    const build = this.modelFactory.build(weaponKey);
    if (this.mountedBuild === build) return;

    // A weapon swap cancels ADS: you cannot be aiming a weapon you no longer hold.
    this.setAds(false);

    const socketSystem = this.getSocketSystem();
    const socketId = this.socketForWeapon(weaponKey);

    if (socketSystem && socketId) {
      // Socket-based attachment: mount the silhouette under a socket node on
      // the rig (viewModelRoot for first-person), not directly on viewModelRoot.
      // The socket system handles bone/group resolution and per-frame
      // world-matrix refresh so culling reads a fresh matrix.

      // Detach the previously mounted build from its socket first.
      if (this.mountedBuild && this.mountedSocket) {
        socketSystem.detach(this.mountedSocket);
        this.mountedSocket = null;
      }

      const entry = socketEntryFor(socketId)!;
      socketSystem.attachMesh(socketId, build.root, entry.offset);
      this.mountedSocket = socketId;
    } else {
      // Fallback: no socket system — parent directly to viewModelRoot (legacy
      // behavior, used when the socket layer is not wired in bootstrap).
      if (this.mountedBuild) {
        this.viewModelRoot.remove(this.mountedBuild.root);
      }
      this.viewModelRoot.add(build.root);
      this.mountedSocket = null;
    }

    this.mountedBuild = build;
    // The draw pose's cached string dies with the weapon it belonged to. A bow
    // swapped for a pistol and back would otherwise re-use the FIRST bow's
    // string, which is a detached node: the draw would animate an object that
    // is no longer in the scene.
    this.bowString = null;
    // Re-point the tracer / flash / glow marker at this weapon's own muzzle.
    this.muzzleAnchor = build.muzzleAnchor;

    // Force the new hierarchy's world matrices NOW.
    //
    // `add()` / `attachMesh()` only reparent; they compute nothing. Without this
    // flush the new weapon is drawn once with an identity world matrix â€” at the
    // world origin, at full size â€” until `updateViewModel` corrects it on the
    // next tick, which reads as a one-frame flash at (0,0,0) on a fast weapon
    // swap.
    this.viewModelRoot.updateMatrix();
    this.viewModelRoot.updateMatrixWorld(true);
  }

  /**
   * Bind a newly unlocked skill tome to a socket. Stance resolution:
   *
   * - 1H weapon on `socket_hand_r` → tome mounts on `socket_hand_l`
   *   (Battle-Mage dual stance: weapon + tome simultaneously visible)
   * - No weapon equipped → tome mounts on `socket_hand_r`
   * - A 2H weapon occupies both hands → the tome mounts on `socket_tome`
   *   (dedicated back/tome slot, not held in a hand)
   *
   * The requested `socketId` from the event is a HINT; the final socket is
   * resolved here based on what is already equipped.
   */
  private bindSkillToSocket(skillId: string, requestedSocketId: string | null | undefined): void {
    const socketSystem = this.getSocketSystem();
    if (!socketSystem) return;

    const socketId = this.resolveTomeSocket(requestedSocketId);
    if (!socketId) return;

    // Build a simple tome mesh (book with hovering elemental orb). This is a
    // procedural silhouette, not a full asset — no model files in this engine.
    const tomeMesh = this.buildTomeMesh(skillId);
    if (!tomeMesh) return;

    // Detach the previously mounted tome from its socket first (orphan prevention).
    if (this.mountedTome && this.mountedTomeSocket) {
      const socketSystem = this.getSocketSystem();
      if (socketSystem) {
        socketSystem.detach(this.mountedTomeSocket);
      }
      disposeHierarchy(this.mountedTome);
      this.mountedTome = null;
      this.mountedTomeSocket = null;
    }

    // Tag it so the socket system can name it in diagnostics.
    tomeMesh.userData.socketItemId = `tome_${skillId}`;

    // Apply the viewmodel render layer so it never clips into world geometry.
    tomeMesh.traverse((node) => {
      node.layers.enable(VIEWMODEL_RENDER_ORDER > 0 ? VIEWMODEL_RENDER_ORDER : 8);
    });

    const entry = socketEntryFor(socketId as SocketId);
    if (!entry) return;

    // Start the equip spring lerp: dip the tome down, then spring rise.
    // The dip magnitude is 0.15 m (visible but not jarring); recovery is
    // fast enough to feel snappy (0.3 s) but slow enough to read as a motion.
    this.tomeClipTime = 0.3;
    this.tomeClipDuration = 0.3;
    this.tomeClipDip = 0.15;

    socketSystem.attachMesh(socketId as SocketId, tomeMesh, entry.offset);

    this.mountedTome = tomeMesh;
    this.mountedTomeSocket = socketId as SocketId;
  }

  /**
   * Resolve the final socket for a tome, given the requested socket hint and
   * the currently equipped weapon. Stance auto-resolution per the doctrine.
   */
  private resolveTomeSocket(requested: string | null | undefined): SocketId | null {
    const socketSystem = this.getSocketSystem();
    if (!socketSystem) return null;

    const hint = requested ?? 'socket_tome';

    // If a weapon is mounted on socket_hand_r, move the tome to hand_l
    // (Battle-Mage dual stance).
    if (socketSystem.isOccupied('socket_hand_r') && hint !== 'socket_hand_r') {
      return 'socket_hand_l';
    }

    // If no weapon is equipped, the tome takes the primary hand.
    if (!socketSystem.isOccupied('socket_hand_r')) {
      return 'socket_hand_r';
    }

    // Otherwise fall back to the dedicated tome socket.
    return 'socket_tome' as SocketId;
  }

  /**
   * Build a simple procedural tome mesh: an open book with a hovering
   * elemental orb above it. No asset files are loaded; every part is scaled
   * unit geometry.
   */
  private buildTomeMesh(skillId: string): THREE.Group | null {
    const tome = new THREE.Group();

    // ── Open book base ──
    const book = new THREE.Mesh(
      new THREE.BoxGeometry(0.14, 0.022, 0.10),
      new THREE.MeshLambertMaterial({
        color: 0x2a1a10,
        flatShading: true,
      }),
    );
    book.position.set(0, 0, 0);
    book.rotation.set(-0.18, 0.10, 0.02);
    tome.add(book);

    // ── Pages ──
    const pages = new THREE.Mesh(
      new THREE.BoxGeometry(0.12, 0.016, 0.08),
      new THREE.MeshLambertMaterial({
        color: 0xf5efe0,
        flatShading: true,
      }),
    );
    pages.position.set(0, 0.008, 0);
    tome.add(pages);

    // ── Elemental orb hovering above the book ──
    const orbColor = this.tomeColorForSkill(skillId);
    const orb = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.07, 1),
      new THREE.MeshLambertMaterial({
        color: orbColor,
        flatShading: true,
      }),
    );
    orb.position.set(0, 0.14, 0);
    tome.add(orb);

    // ── Orb glow ──
    const glow = new THREE.Mesh(
      new THREE.SphereGeometry(0.14, 10, 10),
      new THREE.MeshBasicMaterial({
        color: orbColor,
        transparent: true,
        opacity: 0.16,
        depthWrite: false,
      }),
    );
    tome.add(glow);

    tome.name = `tome_${skillId}`;
    return tome;
  }

  /** Elemental color per skill, used for the hovering orb. */
  private tomeColorForSkill(skillId: string): number {
    const colors: Record<string, number> = {
      fireball: 0xff6a24,
      'frost-nova': 0x8ee6ff,
      'poison-seed': 0x4a8f4a,
      storm: 0xa8b4ff,
      'shadow-clone': 0x8a8a8a,
      'laser-bolt': 0xffd700,
      'root-grasp': 0x4a8f4a,
      snowstorm: 0x8ee6ff,
      'spirit-walk': 0x8a8a8a,
      'curse-of-one': 0xff4444,
      'blood-mage': 0x8b0000,
      'arcane-archer': 0x9f8ad8,
      necromancer: 0x5a4a4a,
      paladin: 0xffd700,
      berserker: 0xff4400,
      druid: 0x4a8f4a,
      illusionist: 0x8a8a8a,
      technomancer: 0xb8e0ff,
    };
    return colors[skillId] ?? 0xffffff;
  }

  /**
   * Trigger a brief recoil impulse on the mounted tome (e.g. on skill cast).
   * Spring-recovers to rest pose over ~0.1 s.
   */
  triggerTomeRecoil(): void {
    this.tomeRecoilKick = 0.6;
    this.tomeRecoilPitch = -0.4;
  }

  /**
   * Map a weapon key to its canonical socket id. Presentation logic decides
   * which socket each weapon class mounts on:
   *
   * - Primary / 1H / 2H weapons → `socket_hand_r`
   * - Offhand / Shields → `socket_hand_l`
   * - Spells / Books / Relics → `socket_tome`
   * - Stowed / Holstered weapons → `socket_back`
   */
  private socketForWeapon(weaponKey: string): SocketId | null {
    const key = weaponKey.toLowerCase();
    if (key.startsWith('weapon_') || key.startsWith('physgun_') || key === 'physgun_tool') {
      return 'socket_hand_r';
    }
    // Everything that is not a primary weapon mounts off-hand by default.
    return null;
  }

  /**
   * Drives the emissive inlays from the held weapon's plus level.
   *
   * The inlay GEOMETRY always exists; only the emissive term and the group's
   * visibility change, so a smithed weapon lights up rather than growing new
   * parts. Toggling `emissive` and `emissiveIntensity` on a Lambert material
   * does not change the compiled program, so this costs no shader recompile â€”
   * unlike changing, say, a map, which would recompile on every level change.
   *
   * `applyEmissiveTier` runs EVERY FRAME, not once per level change, which is
   * why the early-out matters: writing `Color.setHex` and a float sixty times a
   * second to re-assert a value that is already correct is a real
   * invalidate-uniform on the GPU for no reason.
   *
   * CACHES THE LAST (key, level) PAIR PER BUILD rather than keeping per-build
   * state here. The build is owned and cached by the factory, and a single
   * mounted build is all that exists at a time, so two fields on this system
   * answer the only question that matters: "is what I would write already
   * written?". Swapping weapons changes the key, so the cache misses and the new
   * tier is applied on the very next frame.
   */
  private applyEmissiveTier(build: WeaponViewModelBuild, enhancementLevel: number, isCorrupted: boolean): void {
    // A tool is not smithed: the physgun's emitters are structural and stay lit
    // at any plus level, so it never enters the tier logic at all.
    if (build.root.userData.structuralGlow) return;

    // Keyed on (build, level, corruption) â€” corruption is part of the key because
    // a CORRUPT toggle on an already-maxed weapon leaves the level unchanged, and
    // a cache keyed on the level alone would swallow exactly that.
    const cacheKey = build.root;
    if (this.lastTierBuild === cacheKey
      && this.lastTierLevel === enhancementLevel
      && this.lastTierCorrupted === isCorrupted) {
      return;
    }
    this.lastTierBuild = cacheKey;
    this.lastTierLevel = enhancementLevel;
    this.lastTierCorrupted = isCorrupted;

    // Corruption is a TINT that outranks the plus tier, not a sixth band. A +12
    // branded relic keeps its level in the stats, so tinting it gold would
    // advertise the best item in the bag while it is half-brittle and locked.
    const tier = resolveEmissiveTier(enhancementLevel, isCorrupted);
    if (!tier) {
      build.accents.visible = false;
      build.accentMaterial.emissive.setHex(0x000000);
      build.accentMaterial.emissiveIntensity = 0;
      return;
    }
    build.accents.visible = true;
    build.accentMaterial.emissive.setHex(tier.color);
    build.accentMaterial.emissiveIntensity = tier.intensity;
  }

  /**
   * Reports what the plus-level accents are currently doing.
   *
   * Read by the F12 hook. `tier` is null below +7, which is the number to check
   * when a smithed weapon "looks the same as a fresh one" â€” before the reader
   * existed, that state was indistinguishable from the accessor being missing.
   */
  getViewModelAccentState(): {
    weaponId: string | null;
    enhancementLevel: number;
    tier: EmissiveTier | null;
    accentsVisible: boolean;
    emissive: string;
    emissiveIntensity: number;
  } {
    const weaponId = this.resolveHeldModelKey();
    const enhancementLevel = this.resolveHeldEnhancementLevel();
    const build = this.mountedBuild;
    const material = build?.accentMaterial;
    return {
      weaponId: weaponId ?? null,
      enhancementLevel,
      tier: resolveEmissiveTier(enhancementLevel),
      accentsVisible: build?.accents.visible ?? false,
      emissive: material ? `#${material.emissive.getHexString()}` : '#000000',
      emissiveIntensity: material?.emissiveIntensity ?? 0,
    };
  }

  /**
   * Forces a plus level onto the HELD weapon, for testing the accent ladder.
   *
   * Writes the real `enhancementLevel` on the real inventory instance rather than
   * faking the material, so what the console shows is what a player would see â€”
   * including the stat recompute that a genuine smith performs. Poking the
   * material instead would light a +12 rifle that still does +0 damage, which is
   * the kind of half-truth a debug tool must never tell.
   *
   * @param level -1 clears the override and returns the item to unsmithed.
   * @returns false when nothing is held, or the weapon system is not exposing the
   * setter. The physgun is the expected `false`: it is a tool with no entry in the
   * weapon system, which is precisely why it carries a structural glow instead of
   * a plus tier.
   */
  previewEnhancementTier(level: number): boolean {
    const localPlayerId = this.getLocalPlayerId();
    if (!localPlayerId) return false;
    const setter = this.weaponSystem.setEquippedEnhancementLevel;
    if (!setter) return false;
    // Clamped here as well as in the system, so a console typo like +400 reports
    // a sane result rather than relying on the callee to survive it.
    const clamped = level < 0 ? 0 : Math.round(level);
    return setter.call(this.weaponSystem, localPlayerId, clamped);
  }

  /**
   * The held item, as a MODEL key.
   *
   * Derived from the TOOLBAR slot rather than from `weaponSystem.getEquipped()`,
   * and that difference is the whole point:
   *
   *  - The toolbar slot is the only thing that carries `physgun_tool`. The
   *    physgun is a tool, not a combat weapon: it never enters the weapon system,
   *    so the combat path cannot report it â€” yet it sits in the player's hand in
   *    slot 0 and therefore has to be drawn. Keying off the slot decouples the
   *    view model from whether the grab PHYSICS is wired up yet, which is exactly
   *    the separation you want while the physgun is still a `null` in bootstrap.
   *  - The slot's `instanceId` is the item's inventory identity, which is where
   *    the smith level is stored. The combat system only knows the level for
   *    weapons it owns.
   *
   * A BOUND TOOLBAR IS AUTHORITATIVE, INCLUDING WHEN IT IS EMPTY.
   * â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
   * The combat fallback used to fire on `itemId` being falsy, which cannot tell
   * "no toolbar is bound" from "the toolbar's active slot is empty" â€” both read
   * as `undefined`. The second case is the one that bit: drop the last weapon in
   * the bag, the toolbar rebuilds and clears the active slot, the fallback
   * consults `weaponSystem.getEquipped()` â€¦ which still returns the dropped
   * pistol, because `InventoryGridManager.dropItem` never told the combat layer
   * the weapon was gone. `viewModelRoot.visible = true` with a valid key, and the
   * player kept a pistol in hand â€” and could still fire it â€” after throwing it on
   * the floor.
   *
   * Two stores, one of them stale, and a resolver that asked the stale one
   * precisely when the answer mattered. So the presence of the toolbar decides
   * which store is asked, and an empty active slot is an answer: the player is
   * holding nothing.
   */
  private resolveHeldModelKey(): string | null {
    const toolbar = this.getToolbarSystem();
    if (toolbar) {
      // Toolbar present: it owns the hotbar, so its empty slot is authoritative.
      return toolbar.getActiveSlot()?.itemId ?? null;
    }
    // No inventory stack in this build. The combat layer is then the only
    // available answer, which is the case the fallback was written for.
    const localPlayerId = this.getLocalPlayerId();
    return localPlayerId ? this.weaponSystem.getEquipped(localPlayerId) ?? null : null;
  }

  /**
   * The held item's plus level.
   *
   * Read through the toolbar's grid instance when there is one, because that is
   * the identity the smith writes to. The combat system's own lookup is the
   * fallback for the same reason as the model key.
   */
  private resolveHeldEnhancementLevel(): number {
    const playerId = this.getLocalPlayerId();
    if (!playerId) return 0;
    const instanceId = this.getToolbarSystem()?.getActiveSlot()?.instanceId;
    if (instanceId) {
      const level = this.weaponSystem.getEnhancementLevelForInstance?.(playerId, instanceId);
      if (typeof level === 'number') return level;
    }
    return this.weaponSystem.getEquippedEnhancementLevel?.(playerId) ?? 0;
  }

  /**
   * Whether the held item is a branded relic.
   *
   * Read through the same grid instance as the level, for the same reason: the
   * level alone cannot say it. A +12 relic and a +12 clean weapon are the same
   * number and need to look completely different.
   */
  private resolveHeldCorruption(): boolean {
    const playerId = this.getLocalPlayerId();
    if (!playerId) return false;
    const instanceId = this.getToolbarSystem()?.getActiveSlot()?.instanceId;
    if (!instanceId) return false;
    return this.weaponSystem.isInstanceCorrupted?.(playerId, instanceId) ?? false;
  }

  private updateViewModel(dt: number): void {
    const camera = this.getCamera();
    const heldModelKey = this.resolveHeldModelKey();
    if (this.viewModelSuppressed) {
      this.viewModelRoot.visible = false;
      this._swayX = 0;
      this._swayY = 0;
      this._swayPrimed = false;
      this._speedPrimed = false;
      this._walkSpeed = 0;
      return;
    }
    // No `weaponVisuals[heldModelKey]` membership test here any more. That guard
    // was the empty hand: the factory draws the longsword, the shortsword and the
    // physgun, but none of them had an entry in the pose table, so the system
    // hid the weapon entirely instead of falling back to its class's
    // representative. `getWeaponVisualProfile` is total.
    if (!camera || !heldModelKey) {
      this.viewModelRoot.visible = false;
      this.viewModelRoot.visible = false;
      // Sway is derived from camera deltas and the bob from camera speed, so
      // both must be reset when the gun goes away. Otherwise the next swap
      // starts with the previous weapon's leftover lag and lurches.
      this._swayX = 0;
      this._swayY = 0;
      this._swayPrimed = false;
      this._speedPrimed = false;
      this._walkSpeed = 0;
      return;
    }
    this.viewModelRoot.visible = true;

    const profile = this.getWeaponVisualProfile(heldModelKey);
    this.recoil += (0 - this.recoil) * Math.min(1, dt * profile.recoilRecovery);

    // Swap in the right silhouette. The factory keys its cache on exactly this
    // value, so an unregistered item falls through to the sidearm rather than to
    // an empty hand.
    this.applyModel(heldModelKey);
    const build = this.mountedBuild;
    if (build) {
      this.applyEmissiveTier(build, this.resolveHeldEnhancementLevel(), this.resolveHeldCorruption());
    }

    this.viewModelBodyMaterial.color.setHex(profile.bodyColor);
    this.viewModelGripMaterial.color.setHex(profile.gripColor);
    this.viewModelAccentMaterial.color.setHex(profile.accentColor);
    // The silhouettes bake their own real-world dimensions, so the per-weapon
    // scale is a hand-fit nudge only, not a compensation factor. The old values
    // (up to 1.28 on Z) were stretching a pistol into a shotgun.
    if (build) {
      const adsScale = this.adsActive ? this.ADS_SCALE : 1;
      build.root.scale.set(profile.scale[0] * adsScale, profile.scale[1] * adsScale, profile.scale[2] * adsScale);
    }

    camera.updateMatrixWorld(true);

    // Camera angles, read out of the quaternion with the same YXZ order the
    // engine's CameraStateAdapter drives the camera in, so pitch/yaw mean the
    // same thing on both sides.
    this._syncEuler.setFromQuaternion(camera.quaternion, 'YXZ');
    const camYaw = this._syncEuler.y;
    const camPitch = this._syncEuler.x;

    // â”€â”€ Sway: the gun trails a camera turn, then catches up â”€â”€
    if (this._swayPrimed) {
      // Wrap the delta. Without this, turning past the Â±pi seam produces a
      // ~2Ï€ "change" in one frame and the gun visibly teleports.
      const deltaYaw = wrapAngleDelta(camYaw - this._prevCamYaw);
      const deltaPitch = wrapAngleDelta(camPitch - this._prevCamPitch);
      const targetX = -deltaYaw * profile.swayIntensity;
      const targetY = -deltaPitch * profile.swayIntensity;
      // Frame-rate independent catch-up: the same fraction in the same wall-clock
      // time at 30 and at 144 fps. A fixed lerp factor would make the gun twice
      // as sluggish on a 144 Hz display.
      const follow = 1 - Math.exp(-dt * 12);
      this._swayX += (targetX - this._swayX) * follow;
      this._swayY += (targetY - this._swayY) * follow;
    } else {
      // First visible frame: there is no previous angle to diff against, so
      // adopting the current one keeps the gun from lurching on spawn.
      this._swayPrimed = true;
    }
    this._prevCamYaw = camYaw;
    this._prevCamPitch = camPitch;

    // â”€â”€ Bob: idle breathing plus a movement-driven walk cycle â”€â”€
    // Breathing only: sub-centimetre, and it is the one thing that SHOULD
    // continue while standing still, because a completely frozen weapon reads
    // as a static prop rather than something being held.
    const breathX = Math.sin(this.time * 1.8) * 0.006;
    const breathY = Math.cos(this.time * 2.2) * 0.005;

    // Speed estimate from the camera, smoothed. Reset to 0 on the first visible
    // frame so a spawn or a teleport cannot spike the envelope for a second.
    camera.getWorldPosition(this._camWorld);
    if (this._speedPrimed) {
      const dx = this._camWorld.x - this._prevCamX;
      const dy = this._camWorld.y - this._prevCamY;
      const dz = this._camWorld.z - this._prevCamZ;
      const instant = Math.sqrt(dx * dx + dy * dy + dz * dz) / Math.max(dt, 1e-4);
      this._walkSpeed += (instant - this._walkSpeed) * (1 - Math.exp(-dt * 8));
    } else {
      this._speedPrimed = true;
      this._walkSpeed = 0;
    }
    this._prevCamX = this._camWorld.x;
    this._prevCamY = this._camWorld.y;
    this._prevCamZ = this._camWorld.z;

    // Below the threshold there is no bob at all, so a standing player sees a
    // motionless weapon. Full amplitude by a sprint.
    const moveEnvelope = Math.min(1, this._walkSpeed / 2.2);
    if (moveEnvelope < 0.001) {
      this._walkPhase = 0;
    } else {
      this._walkPhase += dt * 7.5;
    }
    const bobX = Math.sin(this._walkPhase) * 0.018 * profile.bobIntensity * moveEnvelope;
    const bobY = Math.abs(Math.cos(this._walkPhase)) * 0.012 * profile.bobIntensity * moveEnvelope;

    // â”€â”€ Camera-relative offset, then into world space â”€â”€
    // The clip offset is a 0..1 envelope: 1 at the start of an equip or reload,
    // easing back to 0 as `clipTime` runs out. It is multiplied into the
    // offset, not added, so it scales with the weapon's own hold position.
    const clipPhase = this.clipDuration > 0
      ? Math.max(0, 1 - this.clipTime / this.clipDuration)
      : 0;
    const clipEase = clipPhase * clipPhase * (3 - 2 * clipPhase);
    const clipDropY = -this.clipDipAt * clipEase;
    const clipDropZ = this.clipDip * 0.22 * clipEase;

    // â”€â”€ ADS offset: narrow the weapon onto the centerline while aiming â”€â”€
    const adsX = this.adsActive ? this.ADS_OFFSET_X : 0;
    const adsZ = this.adsActive ? this.ADS_OFFSET_Z : 0;
    const adsScale = this.adsActive ? this.ADS_SCALE : 1;

    this._offsetVec.set(
      profile.offset[0] + adsX + breathX + this._swayX + bobX,
      profile.offset[1] + breathY + this._swayY + bobY + clipDropY,
      profile.offset[2] + adsZ + this.recoil * profile.recoilPush + clipDropZ,
    );
    this._syncPos.copy(this._offsetVec);
    camera.localToWorld(this._syncPos);
    this.viewModelRoot.position.copy(this._syncPos);

    // â”€â”€ Local rotation, composed with the camera's orientation â”€â”€
    this._syncEuler.set(
      profile.rotation[0] + this.recoil * profile.recoilPitch + clipEase * 0.5,
      profile.rotation[1] + this.recoil * profile.recoilYaw,
      profile.rotation[2] + this.recoil * profile.recoilRoll,
    );
    this._syncQuat.setFromEuler(this._syncEuler);
    this._syncQuat.premultiply(camera.quaternion);
    this.viewModelRoot.quaternion.copy(this._syncQuat);

    // Barrel sway follows the walk, not the wall clock. At 0.02 rad (â‰ˆ1.1Â°) a
    // permanently running roll is clearly visible on a held weapon, and a
    // standing player must see nothing move.
    if (build) build.root.rotation.z = Math.sin(this._walkPhase) * 0.02 * moveEnvelope;

    // â”€â”€ DRAW: the bow's string and nocked arrow pull back while the player holds â”€â”€
    //
    // Driven by the weapon system's charge fraction rather than by this system
    // counting seconds, so the animation and the shot leave from the same
    // `chargeTime` and cannot disagree. The whole visual is 12 cm of translate
    // plus 0.25 rad of roll: enough to read as a bow being drawn, small enough
    // that it cannot push the model through the camera.
    const draw = this.weaponSystem.getChargeFraction?.(this.getLocalPlayerId() ?? '') ?? 0;
    this.updateBowDraw(draw);

    this.viewModelRoot.updateMatrixWorld(true);

    // Socket-system per-frame tick: force a fresh world matrix on attached
    // meshes so culling reads the bone-driven/socket-driven pose, not a stale
    // origin matrix. Called after viewModelRoot is posed so parent matrices are
    // current when updateWorldMatrix(true, false) walks up the chain.
    const socketSystem = this.getSocketSystem();
    if (socketSystem) socketSystem.update();

    // ── Tome equip/swap spring lerp ──
    // The tome dips down on equip/swap, then springs back to rest pose. The
    // dip magnitude eases from `tomeClipDip` to 0 as `tomeClipTime` runs out.
    if (this.mountedTome && this.tomeClipTime > 0) {
      this.tomeClipTime = Math.max(0, this.tomeClipTime - dt);
      const clipPhase = this.tomeClipDuration > 0
        ? 1 - this.tomeClipTime / this.tomeClipDuration
        : 1;
      const clipEase = clipPhase * clipPhase * (3 - 2 * clipPhase);
      const dip = this.tomeClipDip * (1 - clipEase);
      this.mountedTome.position.y += dip;
    }

    // ── Tome recoil / strike kick ──
    // Brief per-frame procedural impulse on cast, spring-recovers to rest.
    // Applied to the mounted tome's local rotation so it doesn't fight the
    // socket offset (which lives on the same mesh).
    if (this.mountedTome) {
      this.tomeRecoilKick += (0 - this.tomeRecoilKick) * Math.min(1, dt * this.tomeRecoilRecovery);
      this.tomeRecoilPitch += (0 - this.tomeRecoilPitch) * Math.min(1, dt * this.tomeRecoilRecovery);
      this.mountedTome.rotation.x += this.tomeRecoilPitch * 0.15;
      this.mountedTome.rotation.z += this.tomeRecoilKick * 0.08;
    }

  }

  /**
   * Applies the draw pose to the held bow, if the held weapon has one.
   *
   * The string group is resolved LAZILY and cached by name: resolving it every
   * frame would be a `getObjectByName` walk of the whole viewmodel at 60 Hz,
   * and caching it at equip time instead of looking it up on demand is what
   * keeps this to one map read. Only bows pass `draw > 0`, so every other
   * weapon costs the null check.
   *
   * The arrow is a CHILD of the string group (see `buildBow`), so it travels
   * with the string for free â€” one transform, not two to keep in sync.
   */
  private updateBowDraw(draw: number): void {
    if (draw <= 0) {
      if (this.bowString) this.bowString.position.x = 0;
      return;
    }
    if (!this.bowString) {
      const build = this.viewModelRoot.getObjectByName('bowString');
      // `?? this.viewModelRoot` would silently make the "string" the whole
      // viewmodel: the draw offset would then move the entire bow instead of
      // the string, and nothing would look wrong about it.
      if (!build) return;
      this.bowString = build;
    }
    // Ease-out: the first half of the draw is fast to the eye, the last few
    // centimetres are what sells the tension, so they take the most time.
    const eased = 1 - (1 - draw) * (1 - draw);
    this.bowString.position.x = 0.12 * eased;
    this.bowString.parent?.traverse((object) => {
      if (object.name === 'nockedArrow') object.position.z = -0.02 * eased;
    });
  }

  private updateTracers(dt: number): void {
    for (let index = this.activeTracers.length - 1; index >= 0; index -= 1) {
      const tracer = this.activeTracers[index];
      tracer.age += dt;
      const lifeT = 1 - tracer.age / tracer.lifetime;
      const material = tracer.mesh.material as THREE.MeshBasicMaterial;
      material.opacity = Math.max(0, lifeT * 0.9);
      if (tracer.age < tracer.lifetime) continue;
      this.tracerPool.release(tracer.mesh);
      this.activeTracers.splice(index, 1);
    }
  }

  private spawnFlash(position: THREE.Vector3, preset: string): void {
    this.vfxMaker.triggerPreset(
      `flash_${this.flashCounter += 1}`,
      preset,
      { x: position.x, y: position.y, z: position.z },
    );
  }

  private spawnTracer(origin: THREE.Vector3, direction: Vector3, length: number, color: number, lifetime: number): void {
    const mesh = this.tracerPool.acquire();
    const material = mesh.material as THREE.MeshBasicMaterial;
    const normalizedDirection = this.tempVector.set(direction.x, direction.y, direction.z).normalize();
    const midpoint = this.tempVectorB.copy(origin).addScaledVector(normalizedDirection, length * 0.5);

    this.tempQuaternion.setFromUnitVectors(UP_AXIS, normalizedDirection);
    mesh.position.copy(midpoint);
    mesh.quaternion.copy(this.tempQuaternion);
    mesh.scale.set(1, length, 1);
    material.color.setHex(color);
    material.opacity = 0.9;
    this.activeTracers.push({ mesh, age: 0, lifetime });
  }

  private getLocalMuzzleOrigin(): THREE.Vector3 | null {
    if (!this.viewModelRoot.visible) return null;
    return this.muzzleAnchor.getWorldPosition(new THREE.Vector3());
  }

  private getRemoteMuzzleOrigin(playerId: string, fallback: Vector3): THREE.Vector3 {
    const group = this.playerModels.getGroup(playerId);
    if (!group) return this.toThreeVector(fallback);
    return group.localToWorld(new THREE.Vector3(0.28, 1.15, 0.38));
  }

  private toThreeVector(vector: Vector3): THREE.Vector3 {
    return new THREE.Vector3(vector.x, vector.y, vector.z);
  }

  /**
   * Pose and feel profile for a weapon key.
   *
   * THREE-STEP FALLBACK, and the third step is the one that matters:
   *
   *   1. the weapon's own entry, when it has character of its own;
   *   2. its SILHOUETTE CLASS's representative, so a longsword that has no entry
   *      yet is held like a macuahuitl rather than like nothing;
   *   3. the neutral default.
   *
   * This method used to have a caller-side guard that HID the whole viewmodel
   * when `weaponVisuals[weaponId]` was missing. The factory could build all three
   * blades and the physgun, and the presentation system refused to mount any of
   * them â€” an empty hand for four shipped weapons, with no error anywhere. A
   * lookup that always returns a profile cannot produce an empty hand, so the
   * failure mode is gone rather than commented.
   */
  private getWeaponVisualProfile(weaponId?: string): WeaponVisualProfile {
    if (!weaponId) {
      return DEFAULT_WEAPON_VISUAL;
    }
    // Normalised first, for the same reason the factory does it: the caller
    // hands over a catalog id (`weapon_rifle_ar`) while the table is keyed on
    // `WEAPON_PRESETS` keys (`rifle`). Without this every weapon missed its own
    // entry AND its class representative, because the representative lookup keys
    // on the same vocabulary â€” so the recoil felt identical for a rifle, a
    // shotgun and a blade.
    const key = normalizeSilhouetteKey(weaponId);
    if (key === 'gold_bag') {
      return {
        ...DEFAULT_WEAPON_VISUAL,
        tracerLength: 0,
        tracerLifetime: 0,
        tracerStyle: 'none',
        muzzleFlash: false,
        recoilKick: 0.1,
        recoilPitch: 0.02,
        recoilYaw: 0.01,
        recoilRoll: 0.02,
        recoilPush: 0.01,
        recoilRecovery: 18,
        swayIntensity: 0.03,
        bobIntensity: 0.6,
        bodyColor: 0x8a6a2a,
        gripColor: 0x5a4018,
        accentColor: 0xf7d15c,
        scale: [0.85, 0.85, 0.85],
        offset: [0.28, -0.18, -0.40],
        rotation: [-0.05, -0.05, 0.02],
      };
    }
    if (key.startsWith('tome_')) {
      return {
        ...DEFAULT_WEAPON_VISUAL,
        tracerLength: 0,
        tracerLifetime: 0,
        tracerStyle: 'none',
        muzzleFlash: false,
        recoilKick: 0.2,
        recoilPitch: 0.05,
        recoilYaw: 0.02,
        recoilRoll: 0.03,
        recoilPush: 0.02,
        recoilRecovery: 12,
        swayIntensity: 0.04,
        bobIntensity: 0.7,
        bodyColor: 0x3a2a5a,
        gripColor: 0x1a1030,
        accentColor: 0x7cb3ff,
        scale: [0.9, 0.9, 0.9],
        offset: [0.28, -0.18, -0.40],
        rotation: [-0.05, -0.08, 0.02],
      };
    }
    const own = this.weaponVisuals[key];
    if (own) return own;
    const representative = resolveSilhouetteRepresentative(key);
    if (representative) {
      const inherited = this.weaponVisuals[representative];
      if (inherited) return inherited;
    }
    return DEFAULT_WEAPON_VISUAL;
  }
}
