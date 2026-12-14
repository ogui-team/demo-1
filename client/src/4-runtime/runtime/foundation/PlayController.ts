import * as THREE from 'three';
import { getPerspectiveCamera } from '@engine/2-systems/render/Camera';
import {
  applyGameCursor,
  clearGameCursor,
  LOCKED_CURSOR_STYLE,
} from '@engine/2-systems/render/GameCursor';
import { disposeGroundCursorDecal, getGroundCursorDecal } from '@engine/2-systems/render/GroundCursorDecal';
import { isConsoleOpen } from '@engine/4-runtime/editor/Console';
import { isTextEntryTarget } from '@engine/0-foundation/foundation/Utils';
import { PHYSICS_CONSTANTS } from '@engine/PhysicsConstants';
import { gameBus } from '@engine/1-kernel/core/EventBus';
import { setContext } from '@engine/1-kernel/core/InputContext';
import { InputContextManager } from '@engine/1-kernel/core/InputContextManager';
import type { LifecycleOrchestrator } from '@engine/4-runtime/debug/LifecycleOrchestrator';
import { calculateTouchInputDelta, loadSettingsState } from '@engine/4-runtime/ui/SettingsPanel';
import {
  TRAUMA_DECAY_PER_SECOND,
  TRAUMA_FULL_HIT_DAMAGE,
  addTrauma as addTraumaAmount,
  clampTrauma,
  computeTraumaShakeOffset,
  decayTrauma,
} from './TraumaShake';
import {
  consumeJump,
  registerMovementTechniques,
  applyAirReset,
  setGrounded,
  type MovementTechnique,
} from '@engine/2-systems/gameplay/systems/movement';
import { SkillCastInputTrigger, SpellTomeProgression, getSkillProgression } from '@engine/2-systems/gameplay/systems/progression';
import type { SprintStaminaGate } from '@engine/2-systems/gameplay/systems/progression/CharacterStats';
import { FRONTIER_PROFILE_STORAGE_KEY, readStoredCharacterProfile } from '@engine/2-systems/gameplay/systems/frontier/FrontierContracts';
import { resolveSkillDefinition, resolveEvolutionGraph } from '@shared/contracts';
import type { FrontierArchetypeId, FrontierAttributeAllocation, TomePlayerSnapshot } from '@shared/contracts';
import {
  getBinding,
  isActionBindingActive,
  keyForCode,
} from '@engine/0-foundation/foundation/KeybindingStore';
import {
  VIRTUAL_STICK_LOOK_DEADZONE,
  VIRTUAL_STICK_LOOK_RESPONSE,
  VIRTUAL_STICK_MOVE_DEADZONE,
  applyLookDeltaToRotation,
  applyLookResponse,
  applyRadialDeadzone,
  clampDynamicPadCenter,
  resolveMoveMagnitude,
  resolveTouchLookSpeed,
  type StickAxis,
  type VirtualJoystickStyle,
} from './virtualStickMath';
import {
  dispatchTouchActionKey,
  getTouchActionButtons,
  type TouchActionButton,
} from './touchActionBar';

const PLAY_CONTROLLER_DEBUG = false;

/**
 * World-up used to derive the fly-mode strafe vector. Module scope so the hot
 * path allocates nothing: `crossVectors` would otherwise write into a fresh
 * vector every frame.
 */
const FLY_UP = new THREE.Vector3(0, 1, 0);
function debugPlayController(...args: unknown[]): void {
  if (PLAY_CONTROLLER_DEBUG) {
    console.debug(...args);
  }
}
function infoPlayController(...args: unknown[]): void {
  if (PLAY_CONTROLLER_DEBUG) {
    console.log(...args);
  }
}

/**
 * Play Controller
 * Manages player-controlled FPS camera movement for play mode
 * 
 * ─ SAFE-INPUT-GATING: Guards all input requests against lifecycle state and context readiness ─
 */

interface PlayControllerConfig {
  moveSpeed?: number;       // units per second (default 6)
  rotationSpeed?: number;
  enableMouseLock?: boolean;
}

interface VirtualStickDom {
  root: HTMLDivElement;
  movePad: HTMLDivElement;
  moveThumb: HTMLDivElement;
  lookPad: HTMLDivElement;
  lookThumb: HTMLDivElement;
  actionStack: HTMLDivElement;
  jumpButton: HTMLButtonElement;
  shootButton: HTMLButtonElement;
  /** The non-movement action bar (menu/map/score/reload/…/slots). */
  actionBar: HTMLDivElement;
  /** Buttons currently held down, so a teardown can release their keys. */
  heldActionButtons: Set<HTMLButtonElement>;
}

/** The slice of the settings panel the touch controls actually read. */
interface TouchControlSettings {
  joystickStyle: VirtualJoystickStyle;
  touchSensitivity: number;
  invertTouchYAxis: boolean;
}

export class PlayController {
  private camera: THREE.PerspectiveCamera | null;
  private keys: Set<string> = new Set();
  private keyCodes: Set<string> = new Set();
  private totalKeyDownCount = 0;
  private moveSpeed: number;
  private rotationSpeed: number;
  private enableMouseLock: boolean;
  private enabled: boolean = false;
  /** While true, `getMovementInput()` returns zeros — used to stand the player
   *  still during a skill cast (e.g. a 3 s fireball channel). */
  private movementInputLocked = false;
  /**
   * The stamina pool the sprint intent is gated by, when a world installed one
   * (Aurelia hub / frontier). Null means "no gate" and every existing mode
   * behaves exactly as before — editor, tests, minecraft slice.
   */
  private sprintGate: { update: (dt: number, input: { sprint: boolean; moving: boolean }) => void; isSprintBlocked: () => boolean } | null = null;
  /** Cast bar shown during a timed skill channel. */
  private castBarEl: HTMLDivElement | null = null;
  private isPlayActive: boolean = true;
  private scene: THREE.Scene | null = null;

  // ─ SAFE-INPUT-GATING: Lifecycle orchestrator guard ─
  private orchestrator: LifecycleOrchestrator | null = null;

  // ─ INPUT-LOCKOUT-MANAGER: Prevent pointer lock spam
  private inputContextManager: InputContextManager;

  // ─ SAFE-INPUT-GATING: Retry mechanism for deferred pointer lock requests ─
  private pendingLockState: 'IDLE' | 'PENDING_LOCK' = 'IDLE';
  /**
   * Wall-clock stamp of the last lock attempt, in ms.
   *
   * WAS `Engine.time.now()`, and that was the bug this comment exists to
   * prevent being reintroduced.
   *
   * `Engine.time` is the engine's SIMULATION clock — it advances with rendered
   * frames, not with real time. Two situations make it useless as a retry
   * interval:
   *
   * 1. It starts at 0 and `lastLockAttemptTime` started at 0 too, so the very
   *    first attempt computes `0 - 0 = 0`, which is `< MIN_RETRY_INTERVAL_MS`
   *    and therefore DEFERRED. A player who has never locked the pointer cannot
   *    ever lock it, because every attempt looks like a retry that came too
   *    soon after a previous attempt that never happened.
   * 2. In a backgrounded tab the simulation does not advance at all, so the
   *    interval never elapses no matter how long the player waits.
   *
   * Measured live: `lastLockAttemptTime: 0`, `Engine.time.now(): 0`,
   * `mouseLocked: false`. The observable symptom is exactly what a player
   * reports — the game is playable, shooting works, but the camera only turns
   * while a mouse button is held, because `handlePointerMove` falls through to
   * its drag-look branch whenever `mouseLocked` is false.
   *
   * `performance.now()` is monotonic, always advancing, and independent of both
   * frame production and the network. It is the correct clock for a UI retry
   * gate.
   */
  private lastLockAttemptTime = 0;
  private readonly MIN_RETRY_INTERVAL_MS = 100; // Retry at most once per 100ms
  private canvas: HTMLCanvasElement | null = null;

  // Mouse tracking
  private mouseLocked: boolean = false;
  private lookRotation = { x: 0, y: 0, z: 0 };
  /**
   * Movement heading yaw (radians), decoupled from the camera look yaw while
   * freelook is active. Camera orientation may wander under Alt; this stays
   * locked so WASD keeps following the original facing.
   * Convention: radians, YXZ Euler, yaw increasing counter-clockwise when
   * viewed from above (matches THREE.Euler 'YXZ' and lookRotation.y).
   */
  private movementHeadingYaw = 0;
  /** True while Alt is held and the camera is decoupled from movement. */
  private freelookActive = false;
  /** The heading locked at freelook entry; the camera lerps back to it on release. */
  private lockedHeadingYaw: number | null = null;
  /** True during the post-release realignment lerp. */
  private freelookRealigning = false;
  /** Neck-rotation clamp for freelook, radians, symmetric (±limit). */
  public freelookYawLimit = (120 * Math.PI) / 180;
  /** Per-second lerp rate used to realign the camera after freelook release. */
  private readonly freelookRealignRate = 40;

  /**
   * Trauma-driven camera shake state.
   *
   * Kept HERE because this class owns the look: `getViewRotation()` is the
   * single consumer the camera sync reads (see
   * `ClientWorldRuntimeCoordinatorCameraSync`), while `getMovementInput()`
   * reads `lookRotation` DIRECTLY — so a shake applied at the view-rotation
   * seam shakes the AIM without ever steering WASD. A shake that moved the
   * movement vector would make a heavy hit change where the player runs.
   *
   * `traumaTick` is the engine delta accumulator, not `performance.now()`:
   * the offset must be a function of simulated time, so replays and both
   * sides of the net see the same shake.
   */
  private trauma = 0;
  private traumaTick = 0;
  /** The local-player hit subscription, released on disable. */
  private hitUnsub: (() => void) | null = null;
  private dragLookActive = false;
  private lastPointerPosition: { x: number; y: number } | null = null;
  private boundEntityId: string | null = null;
  private reconciliationActiveUntil = 0;
  private reconciliationPositionOverride: { x: number; y: number; z: number } | null = null;
  private readonly reconciliationControlWindowMs = 150;
  private readonly reconciliationDriftThreshold = 0.05;

  private pointerlockChangeHandler: (() => void) | null = null;
  private lifecycleDisposers: Array<() => void> = [];

  private virtualStickDom: VirtualStickDom | null = null;
  private virtualStickDisposers: Array<() => void> = [];
  private moveStickPointerId: number | null = null;
  private lookStickPointerId: number | null = null;
  /**
   * The move stick's DEADZONE-REMAPPED axis (see `applyRadialDeadzone`).
   *
   * It used to store the raw −1..1 offset, and every consumer then re-applied
   * its own threshold — which is how the booleans ended up 4-way while the
   * magnitude nobody computed. One remapped axis in, booleans and magnitude
   * both read from it.
   */
  private moveStickAxis: StickAxis = { x: 0, y: 0, magnitude: 0 };
  private lookStickAxis = { x: 0, y: 0 };
  private moveStickCenter: { x: number; y: number } | null = null;
  private lookStickCenter: { x: number; y: number } | null = null;
  private moveStickRadius = 56;
  private lookStickRadius = 56;
  private readonly virtualLookPixelsPerSecond = 260;
  private readonly virtualStickThumbTravelRatio = 0.52;
  /**
   * The touch settings the knobs read, refreshed on every (re)build.
   *
   * `joystickStyle`, `touchSensitivity` and `invertTouchYAxis` have been
   * offered by the settings panel since it was written and were read by
   * NOTHING — a control that changed nothing, which is worse than no control
   * because it reads as a working preference. The stick setup now consumes
   * them, and the deadzone/response constants come from `virtualStickMath`.
   */
  private touchSettings: TouchControlSettings = {
    joystickStyle: 'Fixed',
    touchSensitivity: 1,
    invertTouchYAxis: false,
  };
  /**
   * Force the touch controls on or off from the URL, for desktop verification
   * (`?touch=1` / `?touch=0`).
   *
   * The auto-detection is right for players, but it means the one person who
   * needs to exercise the touch path — a developer on a mouse — cannot reach
   * it without a device farm. The override exists for that, and it is read
   * once, at setup, exactly like the auto-detection.
   */
  private readonly touchOverride: 'on' | 'off' | null = (() => {
    if (typeof window === 'undefined') return null;
    const param = new URLSearchParams(window.location.search).get('touch')?.toLowerCase();
    if (param === '1' || param === 'true' || param === 'on') return 'on';
    if (param === '0' || param === 'false' || param === 'off') return 'off';
    return null;
  })();
  private readonly mobileTouchCapable = typeof window !== 'undefined'
    && (('ontouchstart' in window) || ((navigator as Navigator).maxTouchPoints ?? 0) > 0);
  private readonly useVirtualTouchControls = this.touchOverride === 'on'
    ? true
    : this.touchOverride === 'off'
      ? false
      : this.mobileTouchCapable
        && (typeof window !== 'undefined'
          ? ((window.matchMedia?.('(pointer: coarse)').matches ?? true) || Math.min(window.innerWidth, window.innerHeight) <= 900)
          : false);
  private virtualJumpPressed = false;
  private virtualShootPressed = false;
  private lastVirtualShootAt = 0;
  private readonly virtualShootRepeatMs = 120;
  private _warnedAboutNoCamera = false;
  private _updateLogCount = 0;
  private _keyDownLogCount = 0;

  /**
   * Free-camera flight. While on, `update()` drives the camera transform
   * directly and emits no movement input, so the simulation and network
   * prediction never see the player moving.
   */
  private flyMode = false;
  private readonly flySpeed = 18;
  private readonly flyBoostMultiplier = 4;
  /** Vertical velocity, integrated so climb and descent have real inertia. */
  private flyVerticalVelocity = 0;
  private _movementTechniquesRegistered = false;
  private _movementTechniques: MovementTechnique[] = [
    { id: 'double-jump', name: 'Double Jump', maxJumps: 2, airDashForce: 12, airPushForce: 8, airwalkEnabled: true },
    { id: 'air-push', name: 'Air Push', airDashForce: 12, airPushForce: 8 },
  ];
  /** Live cast trigger — wired in constructor. Null until dependencies exist. */
  private _skillCastTrigger: SkillCastInputTrigger | null = null;
  /**
   * Tome bridge (inventory ↔ eligibility ↔ cast path), constructed eagerly —
   * its providers are lazy closures resolved per call, so early construction
   * captures no stale nulls. Attached to live systems by
   * `ensureSpellTomeWiring()` once each resolves.
   */
  private readonly _spellTomeBridge: SpellTomeProgression;
  /** Best-known character level for tome gates, from server level-up events. */
  private _tomeKnownLevel = 1;
  private _tomeInventoryAttached = false;
  private _tomeLevelListenerAttached = false;
  private _tomeHudAttached = false;
  private getCursorTarget(): HTMLElement | null {
    if (this.canvas instanceof HTMLElement && this.canvas.isConnected) {
      return this.canvas;
    }

    const canvas = document.querySelector('canvas[data-engine-canvas="true"]');
    return canvas instanceof HTMLElement ? canvas : null;
  }

  /**
   * There is NO reticle in this class, and that is deliberate.
   *
   * It used to build one — a `div[data-play-reticle]` appended to `document.body`
   * at `z-index: 1100`, shown only under pointer lock, because the browser
   * suppresses the OS cursor in exactly that state and a `cursor: url(...)` cannot
   * cover it. That reasoning was correct and the layer worked; what it missed is
   * that the HUD already ships a reticle that does not depend on pointer lock at
   * all, since it is a DOM element too:
   *
   *   `HUDSystem._buildDOM()` → `#_hud_crosshair`, four 1×7 px ticks plus a dimmer
   *   centre dot, inside the HUD root at `z-index: 1000`, shown whenever
   *   `playerMode === 'play'`.
   *
   * That crosshair was invisible for every player in every mode because a boot
   * call in `bootstrapClientRuntime` seeded its suppression flag with `false` and
   * nothing ever cleared it. With that fixed, a second reticle here would put two
   * aim indicators on the same pixel of screen — the HUD's at `1000`, this one at
   * `1100`, both centred, both drawing a gap-and-dot. `HUDSystem` says so itself:
   * "There is exactly ONE crosshair, and it belongs to HUDSystem."
   *
   * So this class owns the pointer half of the dual cursor and nothing else. The
   * reticle half is the HUD's, and the HUD decides when to draw it.
   */

  /**
   * The last cursor state actually written to the DOM, or `null` when nothing has
   * been written yet. Exists so `syncCursorState()` can run every frame without
   * touching `style.cursor` on the 99 frames out of 100 where nothing changed.
   * `null` is deliberately distinct from `false`: it means "unknown", so the first
   * call always writes.
   */
  private cursorStateApplied: boolean | null = null;

  /**
   * The two cursor states, which are NOT opposites of the same thing.
   *
   * Locked: `none`. Under pointer lock the OS arrow is already suppressed by the
   * browser and has no meaningful position — the look direction comes from
   * accumulated `movementX/Y`, not from where the pointer sits — so there is
   * nothing to draw. `#_hud_crosshair` carries the aiming, and it is a DOM
   * element, so pointer lock does not affect it.
   *
   * Unlocked: the game crosshair, on the canvas only. This state is not a rare
   * fallback: pointer lock is requested from a real user gesture and rejected on
   * autostart, so a session that never gets a gesture to click plays unlocked the
   * whole time. Leaving the default browser arrow there costs nothing in latency
   * but claims the wrong thing — a 3D world wants a reticle, and the player is
   * drag-looking rather than pointing at anything.
   *
   * `document.body` is explicitly cleared rather than given the crosshair: a
   * crosshair over menus and admin panels would be a lie about what the pointer
   * is for.
   */
  private setGameplayCursorHidden(hidden: boolean): void {
    const target = this.getCursorTarget();

    if (hidden) {
      if (target) target.style.cursor = LOCKED_CURSOR_STYLE;
      if (document.body) document.body.style.cursor = LOCKED_CURSOR_STYLE;
      return;
    }

    applyGameCursor(target);
    if (document.body) clearGameCursor(document.body);
  }

  /**
   * The one place that decides what the pointer looks like, derived from the live
   * DOM state instead of being told what the state is.
   *
   * WHY DERIVED INSTEAD OF SET AT TRANSITION POINTS
   * ----------------------------------------------
   * `setGameplayCursorHidden(hidden)` is a *command*, and a command can be wrong.
   * It was previously called from three places — `enable()`, `disable()` and
   * `onPointerLockChange()` — and `enable()` passed a literal `false`. If the
   * pointer lock is ALREADY held when `enable()` runs, that command takes the
   * browser-suppressed OS cursor state and stacks a CSS crosshair on top of it,
   * which is a cursor in a position that means nothing while the camera is being
   * turned by `movementX/Y`. Nothing ever repairs it either, because
   * `pointerlockchange` only fires on a *change* — and none is coming.
   *
   * That is not a hypothetical ordering. `startHorde` runs
   * `activateLocalGameplayInput()` (which calls `enable()`) and only afterwards
   * asks for the lock; the menu click path primes the lock *before* the launch;
   * and `InputContextManager` retries the lock from a window click listener that
   * can win the race against the launch sequence.
   *
   * Reading `document.pointerLockElement` makes the decision a pure function of
   * observable state, so it cannot go stale — and calling it from `update()` every
   * frame means a lock that is acquired, lost, or handed to another element is
   * reflected within one frame, whether or not this class was the one that asked
   * for it. The dirty check keeps that to one comparison per frame.
   */
  private syncCursorState(): void {
    // `!= null` and NOT `!== null`, deliberately: the property is typed optional on
    // the cast below, and `undefined !== null` is true. An environment where the
    // property is simply absent — a DOM shim, a test environment that never pins
    // it, a browser build that does not implement pointer lock at all — would then
    // read as PERMANENTLY LOCKED: the cursor is set to `none` for the whole session
    // and `handlePointerMove` is forced down the drag-look branch forever. That is
    // the exact failure the `lastLockAttemptTime` comment above describes, arrived at
    // from the opposite direction, and it is invisible because the symptom is "my
    // mouse only turns while I hold a button".
    const locked = Boolean((document as { pointerLockElement?: unknown }).pointerLockElement);
    this.mouseLocked = locked;
    const hide = this.enabled && locked;
    if (this.cursorStateApplied === hide) return;
    this.cursorStateApplied = hide;
    this.setGameplayCursorHidden(hide);
  }

  setScene(scene: THREE.Scene): void {
    this.scene = scene;
    // A scene change means the old decal is parented to a world that is being torn
    // down, so it is released here rather than left pointing at the outgoing scene.
    // Re-created on the next update against whatever scene arrives.
    disposeGroundCursorDecal();
  }

  /**
   * Link the LifecycleOrchestrator for input gating
   * ─ SAFE-INPUT-GATING: PlayController checks orchestrator.phase before input ─
   */
  setOrchestrator(orchestrator: LifecycleOrchestrator): void {
    this.orchestrator = orchestrator;
    infoPlayController('[PlayController] Orchestrator linked - input gating enabled');
  }

  /**
   * Set the canvas element for pointer lock requests
   * ─ SAFE-INPUT-GATING: Canvas is required for safe pointer lock attempts ─
   */
  setCanvas(canvas: HTMLCanvasElement | null): void {
    this.canvas = canvas;
    if (canvas) {
      if (canvas.tabIndex < 0) {
        canvas.tabIndex = 0;
      }
      canvas.setAttribute('tabindex', String(canvas.tabIndex));
    }
    debugPlayController('[PlayController] Canvas element set for pointer lock', {
      hasCanvas: canvas !== null,
    });
  }

  constructor(config: PlayControllerConfig = {}) {
    this.camera = getPerspectiveCamera();
    this.inputContextManager = new InputContextManager();
    
    if (this.camera) {
      const euler = new THREE.Euler(0, 0, 0, 'YXZ');
      euler.setFromQuaternion(this.camera.quaternion);
      this.lookRotation = { x: euler.x, y: euler.y, z: euler.z };
      this.movementHeadingYaw = this.lookRotation.y;
    }
    this.moveSpeed = config.moveSpeed ?? 6;          // 6 units/second
    this.rotationSpeed = config.rotationSpeed ?? 0.003;
    this.enableMouseLock = config.enableMouseLock !== false;
    if (this.useVirtualTouchControls) {
      // Coarse touch uses on-screen look controls instead of pointer lock.
      this.enableMouseLock = false;
    }

    // ── Skill cast trigger ──
    // Left-click with an active skill tome in the toolbar fires the tome's
    // skill through AbilitySystem (validated server-side in multiplayer).
    // Resolved lazily: the toolbar/ability system may not exist yet at
    // construction time (they are registered during later bootstrap phases),
    // so capturing them here would freeze a null forever.

    // Tome bridge first: the trigger's deps close over it, and its own
    // providers are lazy for the same reason — inventory and profile are
    // re-read per sync, never captured once.
    this._spellTomeBridge = new SpellTomeProgression({
      getInventoryItems: () => Engine.getInventoryGridManager?.()?.getInventory()?.items ?? [],
      getPlayerSnapshot: () => this.readTomePlayerSnapshot(),
    });
    this.lifecycleDisposers.push(() => this._spellTomeBridge.dispose());

    this._skillCastTrigger = new SkillCastInputTrigger({
      getCasterId: () => this.boundEntityId ?? '',
      // A freshly equipped tome has no progress row yet. Seeding level 1 here
      // is what lets the first cast happen at all — XP is only granted AFTER a
      // successful cast, so waiting for a row would be a chicken-and-egg.
      getSkillProgress: (skillId) => getSkillProgression().getOrCreate(skillId),
      getSkillDefinition: (skillId) => resolveSkillDefinition(skillId),
      getEvolutionGraph: (skillId) => resolveEvolutionGraph(skillId),
      activateResolvedSkill: (casterId, resolved, origin, direction, layerMask) =>
        Engine.getGasAbilitySystem?.()?.activateResolvedSkill(casterId, resolved, origin, direction, layerMask) ?? false,
      sendIntent: undefined, // Server send wired via gameBus 'use_ability' in GameplayCommands
      grantSkillXp: (skillId, xp) => getSkillProgression().addExperience(skillId, xp),
      // Tome gate + bend. Ensure-wiring attaches the reactive inventory
      // subscription once its system exists; the per-attempt sync is the
      // backstop so a late bootstrap can never leave the registry stale.
      getTomeEligibility: (skillId) => {
        this.ensureSpellTomeWiring();
        this._spellTomeBridge.sync();
        return this._spellTomeBridge.getEligibility(skillId);
      },
      applyTomeModifiers: (skillId, resolved) => this._spellTomeBridge.applyToResolved(skillId, resolved),
      getActiveToolbarSlot: () => Engine.getToolbarSystem?.()?.getActiveSlot() ?? null,
      getOrigin: () => this.getFireOrigin(),
      getDirection: () => {
        const dir = new THREE.Vector3();
        this.camera?.getWorldDirection(dir);
        return { x: dir.x, y: dir.y, z: dir.z };
      },
      setMovementInputLock: (locked) => this.setMovementInputLock(locked),
      onCastChannelStart: (castTimeMs) => this.showCastBar(castTimeMs),
      onCastChannelEnd: () => this.hideCastBar(),
    });
    this.lifecycleDisposers.push(
      gameBus.on('ENGINE_RESET', () => {
        this.bind(null);
        this.reset();
        // Re-arm the lifecycle gate; the new spawn sequence will unlock it.
        this.isPlayActive = false;
      }),
      gameBus.on('FORCE_REBIND_INPUT', ({ entityId }) => {
        this.bind(entityId);
      }),
      // Tome upgrade purchases: SkillPanel emits intent; the server owns
      // validation (points/rank/caps re-derived from the stored instance in
      // ServerTomeService.upgradeTome). This forwarder only transports — it
      // computes nothing and trusts nothing. Success returns as an inventory
      // sync, which the tome bridge re-reads.
      gameBus.on('SPELL_TOME_UPGRADE_REQUESTED', ({ instanceId, axis }) => {
        try {
          const mpClient = Engine.getSystemRegistry?.()?.getSystem?.('multiplayerClient') as
            | { sendGameplayCommand?: (command: string, data: Record<string, unknown>) => void }
            | undefined;
          mpClient?.sendGameplayCommand?.('upgrade_tome', { instanceId, axis });
        } catch {
          // Best-effort transport: no connection, no purchase. The panel
          // re-renders from the next inventory sync either way.
        }
      }),
      // LifecycleOrchestrator gate — blocks input until spawn sequence completes in multiplayer.
      gameBus.on('LIFECYCLE_PLAY_ACTIVE', () => {
        this.isPlayActive = true;
        // Attach the tome bridge to whichever live systems have resolved by
        // now (inventory reactivity, level tracking, HUD label). Each attach
        // is once-only and retried on the next play-active / cast attempt.
        this.ensureSpellTomeWiring();
        // ─ MULTIPLAYER SYNC FIX: Force context to break deadlock ─
        infoPlayController('[PlayController] LIFECYCLE_PLAY_ACTIVE received - force-activating GAME context');
        this.inputContextManager.forceSetContext('game');
        setContext('game');
        this.enable();
        
        // ─ GESTURE-SAFETY: Pointer lock may only be REQUESTED from a real user
        // gesture (click/keydown). A timer-initiated request is rejected by the
        // browser with "A user gesture is required to request Pointer Lock",
        // which surfaces as an uncaught promise error on autostart. The
        // pending-lock state below stays armed so the FIRST genuine click
        // acquires the lock; until then drag-look keeps the game playable.
        this.pendingLockState = 'PENDING_LOCK';
        
        infoPlayController('[PlayController] Input enabled, PLAY context force-activated');
      }),
      gameBus.on('RECONCILIATION_BEGIN', ({ playerId, tick }) => {
        // ─ FIX #3: isReconciling Guard ─
        // Ensure controller stays active during reconciliation to allow user input
        // to flow through without being blocked. Reconciliation window extends
        // past the END event to cover potential additional corrections.
        this.reconciliationActiveUntil = Engine.time.now() + this.reconciliationControlWindowMs;
        debugPlayController('[PlayController] Reconciliation started, input window extended', {
          playerId,
          tick,
          windowMs: this.reconciliationControlWindowMs,
        });
      }),
      gameBus.on('ENTITY_RECONCILED', ({ correctionDistance, authoritativePosition }) => {
        if (correctionDistance > this.reconciliationDriftThreshold) {
          this.reconciliationPositionOverride = authoritativePosition;
          this.reconciliationActiveUntil = Engine.time.now() + this.reconciliationControlWindowMs;
        }
      }),
    );
  }

  /**
   * Lazily attach the tome bridge to its live sources — each attaches at most
   * once, when its system first resolves (bootstrap registers systems in
   * later phases than this controller's construction). Called on
   * play-active and as a backstop before every tome cast attempt. Every
   * attach is best-effort: the cast gate degrades to profile + possession
   * facts, never to a crash over a cosmetic wiring miss.
   */
  private ensureSpellTomeWiring(): void {
    if (!this._tomeInventoryAttached) {
      const manager = Engine.getInventoryGridManager?.();
      if (manager) {
        this._tomeInventoryAttached = true;
        this.lifecycleDisposers.push(manager.onChange(() => this._spellTomeBridge.sync()));
        this._spellTomeBridge.sync();
      }
    }
    if (!this._tomeLevelListenerAttached) {
      try {
        const mpClient = Engine.getSystemRegistry?.()?.getSystem?.('multiplayerClient') as
          | { on?: (event: string, callback: (payload: { level?: number }) => void) => void }
          | undefined;
        if (mpClient && typeof mpClient.on === 'function') {
          this._tomeLevelListenerAttached = true;
          mpClient.on('player_leveled_up', (payload) => {
            const level = payload?.level;
            if (typeof level === 'number' && Number.isFinite(level) && level >= 1) {
              this._tomeKnownLevel = Math.floor(level);
              this._spellTomeBridge.sync();
            }
          });
        }
      } catch {
        // Level tracking enhances the gate; possession/attribute checks
        // still evaluate from the stored profile.
      }
    }
    if (!this._tomeHudAttached) {
      try {
        const hud = Engine.getSystemRegistry?.()?.getSystem?.('hud') as
          | { setTomeLockProvider?: (provider: ((itemId: string) => string | null) | null) => void }
          | undefined;
        if (hud && typeof hud.setTomeLockProvider === 'function') {
          this._tomeHudAttached = true;
          hud.setTomeLockProvider((itemId) => this._spellTomeBridge.lockedReasonForItem(itemId));
        }
      } catch {
        // The held-item label is cosmetic; the cast gate does not depend on it.
      }
    }
  }

  /**
   * Character facts for tome eligibility. Allocation + archetype come from
   * the stored profile — the same read path the attribute allocator uses —
   * and level is the best-known server level from level-up events. An
   * unreadable profile yields a zero allocation: attribute gates stay closed
   * (the conservative direction) while possession/level gates still evaluate.
   */
  private readTomePlayerSnapshot(): TomePlayerSnapshot {
    let allocation: FrontierAttributeAllocation = { strength: 0, dexterity: 0, vitality: 0, energy: 0 };
    let archetypeId: FrontierArchetypeId | undefined;
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const raw = window.localStorage.getItem(FRONTIER_PROFILE_STORAGE_KEY);
        if (raw) {
          const profile = readStoredCharacterProfile(JSON.parse(raw) as unknown);
          if (profile) {
            allocation = { ...profile.allocation };
            archetypeId = profile.archetypeId;
          }
        }
      }
    } catch (error) {
      debugPlayController('[PlayController] Tome profile read failed; attribute gates stay closed.', error);
    }
    return { level: this._tomeKnownLevel, allocation, archetypeId };
  }

  /**
   * Enable player camera and input handling
   */
  enable(): void {
    if (this.enabled) return;

    this.enabled = true;
    this.isPlayActive = true;
    this.setupVirtualTouchControls();
    this.syncCursorState();
    this.pointerlockChangeHandler = () => this.onPointerLockChange();
    document.addEventListener('pointerlockchange', this.pointerlockChangeHandler);
    gameBus.emit('stateMutation', {
      source: 'PlayController',
      path: 'playController.enabled',
      changedCount: 1,
    });

    infoPlayController('[Play] Player controller enabled');
  }

  /**
   * Disable player camera and input handling
   */
  disable(): void {
    if (!this.enabled) return;

    this.enabled = false;
    this.resetVirtualTouchState();
    this.teardownVirtualTouchControls();
    // The hit subscription goes with the session: a disabled controller that
    // still listened for ENTITY_HIT would accumulate trauma against a player
    // who is not playing, and the next enable would open on a shaking camera.
    if (this.hitUnsub !== null) {
      this.hitUnsub();
      this.hitUnsub = null;
    }
    this.trauma = 0;
    this.traumaTick = 0;
    this.setGameplayCursorHidden(false);
    // The canvas may have been swapped or detached while this controller was
    // enabled, so the next `enable()` has to write the cursor again rather than
    // trust a cached match against an element that is no longer there.
    this.cursorStateApplied = null;

    // Exit pointer lock if active
    if (this.mouseLocked) {
      document.exitPointerLock();
    }

    if (this.pointerlockChangeHandler)
      document.removeEventListener('pointerlockchange', this.pointerlockChangeHandler);

    this.keys.clear();
    this.keyCodes.clear();
    this.dragLookActive = false;
    this.lastPointerPosition = null;
    this.freelookActive = false;
    this.freelookRealigning = false;
    this.lockedHeadingYaw = null;
    gameBus.emit('stateMutation', {
      source: 'PlayController',
      path: 'playController.enabled',
      changedCount: 1,
    });
    infoPlayController('[Play] Player controller disabled');
  }

  isFlyModeEnabled(): boolean {
    return this.flyMode;
  }

  /**
   * Movement payload tag telling an authoritative server that the local entity
   * is in an admin/fly state.
   *
   * Fly mode moves the camera without touching the player entity, so the
   * simulated body is stationary and would look like a player standing still
   * while their view swings wildly across the map. A future server-side
   * movement validator comparing the camera-relative view against the
   * authoritative body would read that as a speedhack or a teleport and either
   * correct the player or flag the session.
   *
   * The tag is carried alongside the input so the server can exempt an
   * acknowledged admin entity from the movement bounds check instead of
   * guessing. It is part of the local input stream only; the offline path never
   * sends it, and `PlayController` still emits no movement input while flying.
   */
  getMovementAuthorityTag(): 'normal' | 'admin_fly' {
    return this.flyMode ? 'admin_fly' : 'normal';
  }

  /**
   * Toggle free-camera flight.
   *
   * Entering fly snaps the camera to the player's eye position so the view does
   * not jump somewhere unrelated. Leaving it hands the camera back to the player
   * and zeroes the accumulated vertical velocity, otherwise the next landing
   * inherits a leftover climb or dive.
   */
  setFlyMode(enabled: boolean): void {
    if (this.flyMode === enabled) return;
    this.flyMode = enabled;
    this.flyVerticalVelocity = 0;

    if (enabled) {
      const camera = this.camera ?? getPerspectiveCamera();
      if (camera) {
        this.camera = camera;
        const player = this.getBoundEntityPosition();
        if (player) {
          camera.position.set(player.x, player.y, player.z);
        }
        this.lookRotation = {
          x: camera.rotation.x,
          y: camera.rotation.y,
          z: camera.rotation.z,
        };
      }
      this.resetVirtualTouchState();
    } else {
      // Snap the camera back onto the player so the transition is not a jump cut.
      const camera = this.camera ?? getPerspectiveCamera();
      const player = this.getBoundEntityPosition();
      if (camera && player) {
        camera.position.set(player.x, player.y, player.z);
      }
    }
  }

  /** Zeigt den Cast-Bar für einen Kanal von `castTimeMs` Millisekunden. */
  /** Lock (channel) or unlock (release) WASD movement — used during casts. */
  setMovementInputLock(locked: boolean): void {
    this.movementInputLocked = locked;
  }

  /** Whether WASD movement is currently locked by an in-progress cast channel. */
  isMovementInputLocked(): boolean {
    return this.movementInputLocked;
  }

  /** Enter freelook: Alt held. Camera decouples from movement heading. */
   setFreelook(enabled: boolean): void {
     if (enabled) this.activateFreelook(); else this.deactivateFreelook();
   }
   setFreelookActive(enabled: boolean): void { this.setFreelook(enabled); }
   setFreelookMode(enabled: boolean): void { this.setFreelook(enabled); }
   setFreeLook(enabled: boolean): void { this.setFreelook(enabled); }
   setFreeLookActive(enabled: boolean): void { this.setFreelook(enabled); }
   setFreeLookMode(enabled: boolean): void { this.setFreelook(enabled); }
   enableFreelook(): void { this.activateFreelook(); }
   disableFreelook(): void { this.deactivateFreelook(); }
   enableFreeLook(): void { this.activateFreelook(); }
   disableFreeLook(): void { this.deactivateFreelook(); }
   activateFreeLook(): void { this.activateFreelook(); }
   deactivateFreeLook(): void { this.deactivateFreelook(); }

   isFreelookActive(): boolean { return this.freelookActive; }
   isFreelooking(): boolean { return this.freelookActive; }
   isFreelookEnabled(): boolean { return this.freelookActive; }
   getFreelookActive(): boolean { return this.freelookActive; }
   isFreeLookActive(): boolean { return this.freelookActive; }
   isFreeLookEnabled(): boolean { return this.freelookActive; }
   isFreeLook(): boolean { return this.freelookActive; }
   getFreeLookActive(): boolean { return this.freelookActive; }
   freeLookActiveState(): boolean { return this.freelookActive; }

   private activateFreelook(): void {
     if (this.freelookActive) return;
     this.freelookActive = true;
     this.lockedHeadingYaw = this.movementHeadingYaw;
     this.freelookRealigning = false;
     try { Engine.getSystemRegistry?.()?.getSystem?.('playerModelSystem')?.setFreeLookActive?.(true); } catch { /* ignore */ }
   }

   private deactivateFreelook(): void {
     if (!this.freelookActive) return;
     this.freelookActive = false;
     if (this.lockedHeadingYaw === null) this.lockedHeadingYaw = this.movementHeadingYaw;
     this.freelookRealigning = true;
     try { Engine.getSystemRegistry?.()?.getSystem?.('playerModelSystem')?.setFreeLookActive?.(false); } catch { /* ignore */ }
   }

  realignCamera(deltaTime: number): void { this.updateFreelookRealignment(deltaTime); }
  realignToHeading(deltaTime: number): void { this.updateFreelookRealignment(deltaTime); }
   tickFreelook(deltaTime: number): void { this.updateFreelookRealignment(deltaTime); }
   updateFreelook(deltaTime: number): void { this.updateFreelookRealignment(deltaTime); }
   updateFreeLook(deltaTime: number): void { this.updateFreelookRealignment(deltaTime); }
   tickFreeLook(deltaTime: number): void { this.updateFreelookRealignment(deltaTime); }
   updateFreeLookRealignment(deltaTime: number): void { this.updateFreelookRealignment(deltaTime); }
  updateFreelookRealignment(deltaTime: number): void {
    if (!this.freelookRealigning || this.lockedHeadingYaw === null) return;
    if (!Number.isFinite(deltaTime) || deltaTime <= 0) return;
    const target = this.lockedHeadingYaw;
    const t = 1 - Math.exp(-this.freelookRealignRate * deltaTime);
    // Clone to avoid in-place mutation of base vectors (doctrine 5).
    const nextYaw = this.lookRotation.y + (target - this.lookRotation.y) * t;
    const nextPitch = this.lookRotation.x + (0 - this.lookRotation.x) * t;
    this.lookRotation.y = nextYaw;
    this.lookRotation.x = nextPitch;
    const done = Math.abs(this.lookRotation.y - target) < 1e-3 && Math.abs(this.lookRotation.x) < 1e-3;
    if (done) {
      this.lookRotation.y = target;
      this.lookRotation.x = 0;
      this.movementHeadingYaw = target;
      this.lockedHeadingYaw = null;
      this.freelookRealigning = false;
    }
  }

  /**
   * THEMA A: Push the ALT aim offset into the avatar's upper torso.
   *
   * While Alt is held (freelook), the aim offset is the camera look delta
   * relative to the movement heading, expressed in local bone space so the
   * capsule/root position never moves. The offset decays back to neutral when
   * Alt is released so the torso returns to facing forward.
   *
   * Convention: pitch = lookRotation.x (up/down), yaw = lookRotation.y minus
   * movementHeadingYaw (left/right relative to where the body is facing). Both
   * are in radians, local bone space relative to root orientation.
   */
  private pushLocalAimOffset(deltaTime: number): void {
    const system = Engine.getSystemRegistry?.()?.getSystem?.('playerModelSystem');
    const setOffset = system?.setLocalAimOffset;
    if (typeof setOffset !== 'function') return;

    const aiming = this.freelookActive;
    const weight = aiming ? 1 : 0;

    let pitch = 0;
    let yaw = 0;
    if (aiming) {
      pitch = this.lookRotation.x;
      yaw = this.lookRotation.y - this.movementHeadingYaw;
      // Normalize yaw to [-PI, PI] so the torso never spins the long way around.
      while (yaw > Math.PI) yaw -= 2 * Math.PI;
      while (yaw < -Math.PI) yaw += 2 * Math.PI;
    }

    setOffset.call(system, pitch, yaw, weight);
  }

  /** Zeigt den Cast-Bar für einen Kanal von `castTimeMs` Millisekunden. */
  showCastBar(castTimeMs: number): void {
    this.hideCastBar();
    const bar = document.createElement('div');
    bar.style.cssText = [
      'position:fixed','left:50%','bottom:14%','transform:translateX(-50%)',
      'width:260px','height:10px','background:rgba(20,16,12,0.75)',
      'border:1px solid #f2d06b','border-radius:6px','overflow:hidden','z-index:9500',
    ].join(';');
    const fill = document.createElement('div');
    fill.style.cssText = [
      'width:100%','height:100%','background:#ffb347','box-shadow:0 0 10px #ffb347',
      `transition:width ${castTimeMs}ms linear`,
    ].join(';');
    bar.appendChild(fill);
    document.body.appendChild(bar);
    this.castBarEl = bar;
    requestAnimationFrame(() => {
      if (!this.castBarEl) return;
      fill.style.width = '0%';
    });
  }

  /** Blendet den Cast-Bar aus. */
  hideCastBar(): void {
    if (this.castBarEl) {
      this.castBarEl.remove();
      this.castBarEl = null;
    }
  }

  private getFireOrigin(): { x: number; y: number; z: number } {
    const entityPosition = this.getBoundEntityPosition();
    if (entityPosition) {
      return {
        x: entityPosition.x,
        y: entityPosition.y - PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT + PHYSICS_CONSTANTS.PLAYER_EYE_HEIGHT,
        z: entityPosition.z,
      };
    }
    return this.camera ? { x: this.camera.position.x, y: this.camera.position.y, z: this.camera.position.z } : { x: 0, y: 0, z: 0 };
  }

  private getBoundEntityPosition(): { x: number; y: number; z: number } | null {
    if (!this.boundEntityId) return null;
    try {
      const entity = Engine.getEntityManager()?.getEntity(this.boundEntityId);
      return entity?.getPosition?.() ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Fly the camera. WASD moves in the view plane, Space/Ctrl (or Q/E) climb and
   * descend, Shift boosts. Vertical motion is integrated rather than applied
   * directly so it has weight, which makes judging height far easier than
   * instant position snapping.
   */
  private updateFlyMode(deltaTime: number): void {
    const camera = this.camera ?? getPerspectiveCamera();
    if (!camera) return;
    this.camera = camera;

    const boost = this.isActionActive('sprint')
      ? this.flyBoostMultiplier
      : 1;
    const speed = this.flySpeed * boost;

    const forwardInput = (this.isActionActive('move_forward') ? 1 : 0)
      - (this.isActionActive('move_backward') ? 1 : 0);
    const strafeInput = (this.isActionActive('move_right') ? 1 : 0)
      - (this.isActionActive('move_left') ? 1 : 0);
    // Space and Control are the natural pair, but both are already used by the
    // normal jump/crouch path, and Q/E are free. Accept all of them so the mode
    // feels right whichever the player reaches for first.
    const climbInput = (this.isActionActive('jump') || this.isActionActive('fly_up') ? 1 : 0)
      - (this.isActionActive('crouch') || this.isActionActive('fly_down') ? 1 : 0);

    const forward = new THREE.Vector3();
    camera.getWorldDirection(forward);
    forward.normalize();

    // Right vector is forward x world-up, so strafing stays level even when the
    // camera is pitched straight up or down.
    const right = new THREE.Vector3().crossVectors(forward, FLY_UP).normalize();

    camera.position
      .addScaledVector(forward, forwardInput * speed * deltaTime)
      .addScaledVector(right, strafeInput * speed * deltaTime);

    // Critically-damped-ish: accelerate toward the target vertical velocity so
    // it ramps in and decays instead of snapping, and clamp so a long hold
    // cannot build up an absurd dive.
    const targetVertical = climbInput * speed;
    const verticalLerp = 1 - Math.exp(-12 * deltaTime);
    this.flyVerticalVelocity += (targetVertical - this.flyVerticalVelocity) * verticalLerp;
    const maxVertical = speed * 2;
    this.flyVerticalVelocity = Math.max(-maxVertical, Math.min(maxVertical, this.flyVerticalVelocity));
    camera.position.y += this.flyVerticalVelocity * deltaTime;
  }

  /**
   * Clear all held input state.
   * Call on death / respawn to prevent stale movement carrying over.
   */
  reset(): void {
    this.keys.clear();
    this.keyCodes.clear();
    this.resetVirtualTouchState();
    this.freelookActive = false;
    this.freelookRealigning = false;
    this.lockedHeadingYaw = null;
    this.movementHeadingYaw = this.lookRotation.y;
    gameBus.emit('stateMutation', {
      source: 'PlayController',
      path: 'playController.reset',
      changedCount: 1,
    });
    infoPlayController('[Play] Player controller reset');
  }

  /**
   * Update camera position and rotation
   */
  update(deltaTime: number): void {
    if (!this._updateLogCount) this._updateLogCount = 0;
    this._updateLogCount++;
    // RATE-LIMITED, and that is the whole point of the change.
    //
    // `PlayController.update` runs once per frame, so an unconditional
    // `console.log` here is 60 lines a second for the length of a session. That
    // is the same shape as the server's 16 GB log incident, and it lands in the
    // one place where it also poisons a measurement: a `console.log` per frame
    // is not free, so the frame time it reports is not the frame time the
    // engine has.
    //
    // The probe stays — it is how the tick driver is verified in a live
    // session — but it now reports every hundred frames, which is still often
    // enough to answer "is this being ticked" and rare enough to read.
    if (this._updateLogCount % 100 === 0) {
      console.log(
        `[PC-UPDATE] update called, enabled=${this.enabled}, keys=${this.keys.size}, mouseLocked=${this.mouseLocked}`,
      );
      infoPlayController(`[PlayController.update] called (every 100 frames). Enabled=${this.enabled}, Keys=${this.keys.size}`);
    }

    if (!this.enabled) {
      return;
    }

    // Freelook realignment tick (per frame, per doctrine 2).
    this.updateFreelookRealignment(deltaTime);

    // Re-derive the reticle/cursor pair every frame rather than trusting that
    // every transition was routed through `onPointerLockChange`. Pointer lock can
    // be taken, dropped, or handed to another element without this class being
    // the one that asked — the menu primes it, the browser drops it when a tab
    // loses focus, and `InputRouter` releases it on a context switch. A state
    // that is only updated on the events this class subscribes to is a state
    // that can disagree with the DOM, and the disagreement is invisible: the
    // player sees a world with no crosshair and no cursor. One comparison per
    // frame is cheaper than that.
    this.syncCursorState();

    // Trauma shake decays on simulated time, and the tick the noise samples
    // advances with it — so the shake is a function of delta time, not of wall
    // clock, and a paused or bullet-timed frame does not jitter the camera.
    this.trauma = decayTrauma(this.trauma, deltaTime);
    this.traumaTick += Math.max(0, deltaTime);

    if (!this.camera) {
      this.camera = getPerspectiveCamera();
    }
    
    if (!this.camera) {
      if (!this._warnedAboutNoCamera) {
        console.warn('[PlayController] No camera available for movement input');
        this._warnedAboutNoCamera = true;
      }
      return;
    }

    // CRITICAL: Ensure canvas has focus during gameplay so keyboard input reaches this controller
    if (this.enabled && this.camera) {
      const canvas = document.querySelector('canvas[data-engine-canvas="true"]') as HTMLCanvasElement;
      if (canvas && document.activeElement !== canvas) {
        canvas.focus();
      }
    }

    // The world-space half of the dual cursor. Placed here because this class
    // already owns the cursor — `setGameplayCursorHidden` above — and because this
    // is the one place that knows BOTH the aim direction and whether the pointer
    // is locked, which is the whole decision:
    //
    //   locked   → the aim is the camera's forward axis, i.e. screen centre. There
    //              is no pointer position to use, and the last one the browser sent
    //              before it locked is stale by however long ago that was.
    //   unlocked → the aim is the pointer, which for this controller means the
    //              drag-look position, and that is the case where a ring settles
    //              visibly behind the arrow and the split is doing its job.
    if (this.scene) {
      const decal = getGroundCursorDecal(this.scene, this.camera);
      // The ground cursor shows during ordinary play so the player always knows
      // where their aim meets the ground. Under pointer lock it centres on screen;
      // with an unlocked pointer it follows the drag-look position.
      if (this.mouseLocked || !this.lastPointerPosition) {
        decal.update(0, 0);
      } else {
        const rect = this.getCursorTarget()?.getBoundingClientRect?.();
        // A null rect is a canvas that is not laid out yet. Feeding unnormalised
        // pixels into the NDC would put the ring somewhere in the world rather than
        // merely being wrong, so screen centre is the safe answer.
        if (!rect || rect.width <= 0 || rect.height <= 0) {
          decal.update(0, 0);
        } else {
          decal.update(
            ((this.lastPointerPosition.x - rect.left) / rect.width) * 2 - 1,
            -(((this.lastPointerPosition.y - rect.top) / rect.height) * 2 - 1),
          );
        }
      }
    }

    if (this.useVirtualTouchControls) {
      // Look stick: radial deadzone (a resting thumb must not turn the
      // camera), then the squared response curve, then the sensitivity the
      // player set — and only then pixels/second. The old path had NO
      // deadzone, so the camera crept whenever a thumb sat near centre.
      const look = applyRadialDeadzone(this.lookStickAxis.x, this.lookStickAxis.y, VIRTUAL_STICK_LOOK_DEADZONE);
      const rate = resolveTouchLookSpeed(this.virtualLookPixelsPerSecond, this.touchSettings.touchSensitivity);
      const lookDeltaX = applyLookResponse(look.x) * rate * deltaTime;
      const rawLookDeltaY = applyLookResponse(look.y) * rate * deltaTime;
      // The settings panel's Y-invert finally has its consumer: it applies to
      // the TOUCH look path only, exactly as its label promises, through the
      // panel's own helper rather than a second copy of the sign flip.
      const lookDeltaY = calculateTouchInputDelta(rawLookDeltaY, this.touchSettings.invertTouchYAxis);
      if (lookDeltaX !== 0 || lookDeltaY !== 0) {
        // The touch knobs (sensitivity, Y-invert) were applied above. Passing
        // `applyMouseSettings: false` is what keeps the MOUSE sensitivity and
        // invert from running a second time over a touch-generated delta — the
        // touch path used to be re-scaled and re-inverted inside
        // `applyLookDelta`, so a mouse invert silently flipped the look stick.
        this.applyLookDelta(lookDeltaX, lookDeltaY, false);
      }

      if (this.virtualShootPressed) {
        const now = Engine.time.now();
        if (now - this.lastVirtualShootAt >= this.virtualShootRepeatMs) {
          this.lastVirtualShootAt = now;
          this.triggerVirtualShoot();
        }
      }
    }


    // BRIDGE: Emit movement input to gameBus so NetworkSyncSystem (in network domain) can receive it
    // This fixes the "Movement Silo" by making input available across domains via the global event bus
    const movementInput = this.getMovementInput();

    // DEBUG: Log movement input every 10 frames
    if (this._updateLogCount % 10 === 0) {
      const hasMovement = movementInput.forward || movementInput.backward || movementInput.left || movementInput.right || movementInput.jump;
      infoPlayController(`[PlayController.update MOVEMENT] f=${movementInput.forward} b=${movementInput.backward} l=${movementInput.left} r=${movementInput.right} jump=${movementInput.jump} sprint=${movementInput.sprint} hasMovement=${hasMovement}`);
    }
    
    // Fly mode drives the camera transform directly and detaches it from the
    // player, but the movement input still needs to reach the server so it can
    // see an admin_fly entity moving the view instead of a speedhacked body.
    if (this.flyMode) {
      this.updateFlyMode(deltaTime);
      // fall through: emit the movement input payload with the authority tag
    }

    const reconciliationActive = this.isReconciliationOverrideActive();
    const reconciliationPositionOverride = reconciliationActive ? this.reconciliationPositionOverride ?? undefined : undefined;
    gameBus.emit('playerMovementInputCaptured', {
      entityId: this.boundEntityId,
      forward: movementInput.forward,
      backward: movementInput.backward,
      left: movementInput.left,
      right: movementInput.right,
      jump: movementInput.jump,
      sprint: movementInput.sprint,
      crouch: movementInput.crouch,
      movementIntent: movementInput.movementIntent,
      yaw: movementInput.yaw,
      pitch: movementInput.pitch,
      authorityTag: this.getMovementAuthorityTag(),
      reconciliationActive,
      reconciliationPositionOverride,
      timestamp: Engine.time.now(),
    });

    // Jump consumed client-side so the MovementTechniqueSystem knows the player
    // spent a jump this frame. The server re-validates independently. In fly mode
    // Space/Ctrl drive vertical flight, not a jump — do not consume the jump budget.
    if (!this.flyMode && movementInput.jump && this.boundEntityId) {
      consumeJump(this.boundEntityId);
    }

    if (reconciliationPositionOverride) {
      this.reconciliationPositionOverride = null;
    }

    // Apply accumulated look rotation to the camera every frame.
    // applyLookDelta (mouse + touch) updates this.lookRotation, but nothing was
    // writing it to this.camera.rotation — so the player could look (lookRotation
    // changed, movement payload yaw/pitch changed) while the rendered camera
    // stayed fixed. Sync the rendered camera to the accumulated look rotation
    // (with trauma shake) every frame.
    const view = this.getViewRotation();
    this.camera.rotation.x = view.x;
    this.camera.rotation.y = view.y;

    // THEMA A: Upper/lower body animation split — route ALT aim offset into the
    // avatar's upper torso while the lower body keeps walking. While Alt is held
    // (freelook), the aim offset is the camera look delta relative to the movement
    // heading, expressed in local bone space so the capsule/root never moves.
    this.pushLocalAimOffset(deltaTime);
  }

  handleKeyDown(e: KeyboardEvent): boolean {
    if (!this._keyDownLogCount) this._keyDownLogCount = 0;
    this._keyDownLogCount++;
    // Lifetime keydown ingestion counter: unlike keys.size, this survives key-up
    // so post-input diagnostics can verify that input events reached the
    // controller even after all keys are released.
    this.totalKeyDownCount += 1;
    if (this._keyDownLogCount % 10 === 0 || (e.key === 'w' || e.key === 'a' || e.key === 's' || e.key === 'd')) {
      infoPlayController(`[PlayController.handleKeyDown] key=${e.key}, enabled=${this.enabled}, isPlayActive=${this.isPlayActive}, phase=${this.orchestrator?.phase}`);
    }

   // Free-look: holding Alt decouples camera rotation from movement heading.
   // Track the key and toggle state even before the enabled gate so a keydown
   // always reflects the physical key, and suppress the browser's Alt menu focus.
   const isAltKey = e.key === 'Alt' || e.key === 'AltLeft' || e.key === 'AltRight'
     || e.code === 'AltLeft' || e.code === 'AltRight';
   if (isAltKey) {
     this.keys.add(e.key);
     this.keyCodes.add(e.code);
     try { e.preventDefault(); } catch { /* ignore */ }
     this.activateFreelook();
   }

   if (!this.enabled) return false;
   if (!this.isPlayActive && !this.isReconciliationOverrideActive()) return false;
   
   // Suppress all input when console is open
   if (isConsoleOpen()) return false;

    // ─ BROWSER-RESERVED COMBOS: crouch is Control, so Ctrl+E is a NORMAL keypress ─
    //
    // Crouch sits on Control (`PlayController` movement reads it from the same
    // event stream), so a player who crouches and presses E — interact, reload,
    // anything — is holding Ctrl when the keydown lands. The browser then fires
    // its own reserved shortcut for that combo: Ctrl+E opens the search bar in
    // Chrome, Ctrl+F find-in-page, Ctrl+P the print dialog. Each one takes focus
    // away from the canvas mid-fight and drops the player out of pointer lock's
    // keyboard path. Ctrl+W was already blocked one branch down; the rest of the
    // reserved space was not.
    //
    // `preventDefault()` suppresses the browser DEFAULT only — it does not stop
    // other listeners, so the app's own capture-phase shortcuts
    // (`UICompositionCoordinator`: Ctrl+K palette, Ctrl+S save, Ctrl+Z undo) run
    // exactly as before, and so does every game handler in the router chain.
    // F5 and F12 are untouched: reload and devtools stay reachable, which is the
    // escape hatch a player debugging a session needs.
    //
    // The editable-target exemption keeps copy/paste/undo working in a focused
    // field (the inventory grid can focus one), and the console is already
    // gated above.
    if ((e.ctrlKey || e.metaKey) && !isTextEntryTarget(e.target as Element | null)) {
      e.preventDefault();
    }

    // Modifier combos are not gameplay keys: without this gate Ctrl+P's
    // suppressed print dialog would still toggle the player into the editor and
    // Ctrl+K would toggle pointer lock while the command palette opens.
    //
    // The key itself comes from the binding store like every other action. The
    // literal branch that used to live here is what kept plain P toggling into
    // the editor after the player rebound the toggle — two owners of one
    // mapping, and the store-routed router handler is the other one.
    if (isActionBindingActive(e, 'editor_toggle')) {
      // Same text-entry guard as the other two P dispatchers (InputRouter
      // global handler, UICompositionCoordinator capture handler): typing
      // the toggle key into a field must never flip edit/play.
      if (isTextEntryTarget(e.target as Element | null)) {
        return false;
      }
      e.preventDefault();
      if (!e.repeat) {
        window.dispatchEvent(new CustomEvent('ui:toggle-editor-play'));
      }
      return true;
    }

    if (e.code === 'KeyW' && e.ctrlKey) {
      // Prevent Ctrl+W from closing the tab in game mode
      e.preventDefault();
    }

    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'ControlLeft', 'ControlRight'].includes(e.code)) {
      e.preventDefault();
    }
    this.keys.add(e.key);
    this.keyCodes.add(e.code);

    // Freelook: holding Alt decouples camera orientation from movement heading.
    if (e.key === 'Alt' || e.code === 'AltLeft' || e.code === 'AltRight') {
      this.activateFreelook();
    }

    // ─ POINTER-LOCK FIX: Only attempt lock on K toggle, not every key ─
    // Removed: aggressive attemptPointerLock() on all non-excluded keys
    // This was causing retry interval spam and blocking legitimate lock attempts

    // ESC key to unlock mouse
    if (e.key === 'Escape' && this.mouseLocked) {
      document.exitPointerLock();
    }

    // K key to toggle mouse cursor
    if (isActionBindingActive(e, 'pointer_lock')) {
      if (this.mouseLocked) {
        document.exitPointerLock();
      } else {
        this.attemptPointerLock();
      }
    }

    return true;
  }

  handleKeyUp(e: KeyboardEvent): boolean {
    if (!this.enabled) return false;
   const isAltKey = e.key === 'Alt' || e.key === 'AltLeft' || e.key === 'AltRight'
     || e.code === 'AltLeft' || e.code === 'AltRight';
   if (isAltKey) {
     try { e.preventDefault(); } catch { /* ignore */ }
   }
   this.keys.delete(e.key);
   this.keyCodes.delete(e.code);
   if (isAltKey) {
     if (!this.keyCodes.has('AltLeft') && !this.keyCodes.has('AltRight') && !this.keys.has('Alt')) {
       this.deactivateFreelook();
     }
   }
   return true;
  }

  handlePointerDown(e: MouseEvent): boolean {
    if (!this.enabled) return false;
    if (!this.isPlayActive && !this.isReconciliationOverrideActive()) return false;
    
    // ─ SKILL CAST: Left-click with an active skill tome fires the skill ─
    if (e.button === 0 && this._skillCastTrigger) {
      if (this._skillCastTrigger.tryCastFromPointer()) {
        return true; // Consumed by skill cast
      }
    }

    // ─ ADS: Right-click aims down sights (FOV tightens, view model centers) ─
    // Works whether or not the pointer is locked: holding the right button keeps
    // ADS active and releasing it cancels.
    if (e.button === 2) {
      const wp = Engine.getWeaponPresentationSystem?.();
      wp?.setAds(true);
      return false; // Don't consume - let other systems see the press too
    }

    // ─ POINTER-LOCK: Try to acquire lock on first click, but don't block combat input ─
    if (e.button === 0 && this.enableMouseLock && !this.mouseLocked) {
      this.dragLookActive = true;
      this.lastPointerPosition = { x: e.clientX, y: e.clientY };
      this.attemptPointerLock();
      // ─ CRITICAL FIX: Don't consume the click - let combat system handle shooting ─
      return false;
    }

    return false;
  }

  handlePointerMove(e: MouseEvent): boolean {
    if (!this.enabled || !this.camera) return false;
    if (!this.isPlayActive && !this.isReconciliationOverrideActive()) return false;

    if (this.mouseLocked) {
      this.applyLookDelta((e as any).movementX || 0, (e as any).movementY || 0);
      return true;
    }

    if ((e.buttons & 1) === 1 && !this.dragLookActive) {
      this.dragLookActive = true;
      this.lastPointerPosition = { x: e.clientX, y: e.clientY };
      return true;
    }

    if (!this.lastPointerPosition) {
      this.lastPointerPosition = { x: e.clientX, y: e.clientY };
      return true;
    }

    const movementX = e.clientX - this.lastPointerPosition.x;
    const movementY = e.clientY - this.lastPointerPosition.y;
    this.lastPointerPosition = { x: e.clientX, y: e.clientY };

    if (!this.dragLookActive) return false;

    this.applyLookDelta(movementX, movementY);
    return true;
  }

  handlePointerUp(e: MouseEvent): boolean {
    if (!this.enabled) return false;
    if (e.button === 0) {
      this.dragLookActive = false;
      this.lastPointerPosition = null;
      // ─ SKILL CAST: Release left-click during a channel cancels it ─
      this._skillCastTrigger?.cancelChannel?.();
    }
    // ─ ADS: Release right-click to leave aim-down-sights ─
    if (e.button === 2) {
      const wp = Engine.getWeaponPresentationSystem?.();
      wp?.setAds(false);
    }
    return false;
  }

  /**
   * ─ SAFE-INPUT-GATING: Graceful pointer lock with retry mechanism ─
   * Attempts to lock pointer with try-catch error handling.
   * If lock fails, sets PENDING_LOCK state for retry on next input.
   * Never crashes - always returns gracefully.
   */
  /**
   * Arm pending pointer lock so the next genuine user gesture (click/keydown)
   * acquires the lock. Used by launch flows that cannot request the lock
   * themselves (no gesture context) — prevents the browser's
   * "user gesture required" rejection from surfacing as an uncaught error.
   */
  armPendingPointerLock(): void {
    if (this.mouseLocked) return;
    this.pendingLockState = 'PENDING_LOCK';
  }

  private attemptPointerLock(): void {
    try {
      // Wall clock, NOT `Engine.time.now()` — see the note on
      // `lastLockAttemptTime` for why the simulation clock deadlocks the first
      // attempt. `performance.now()` is monotonic and always advancing, so the
      // retry gate measures real elapsed time regardless of whether frames are
      // being produced.
      const now = typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now();
      const timeSinceLastAttempt = now - this.lastLockAttemptTime;

      debugPlayController('[PlayController] attemptPointerLock() called', {
        now,
        lastLockAttemptTime: this.lastLockAttemptTime,
        timeSinceLastAttempt,
        threshold: this.MIN_RETRY_INTERVAL_MS,
        willDefer: timeSinceLastAttempt < this.MIN_RETRY_INTERVAL_MS,
      });

      // Check retry interval to avoid spam.
      //
      // The first attempt is ALWAYS allowed, whatever the clock says. The gate
      // exists to throttle a user mashing the click, and a genuine first
      // attempt has nothing to throttle against — comparing it against the
      // initial 0 made the gate defer the one attempt that mattered.
      const isFirstAttempt = this.lastLockAttemptTime === 0;
      if (!isFirstAttempt && timeSinceLastAttempt < this.MIN_RETRY_INTERVAL_MS) {
        if (this.pendingLockState === 'IDLE') {
          debugPlayController('[PlayController] Lock attempt deferred - too soon', {
            timeSinceLastAttempt,
            threshold: this.MIN_RETRY_INTERVAL_MS,
          });
        }
        return;
      }

      this.lastLockAttemptTime = now;

      // Ensure canvas is focused before attempting lock
      const canvas = this.canvas?.isConnected
        ? this.canvas
        : (document.querySelector('canvas[data-engine-canvas="true"]') as HTMLCanvasElement | null);
      if (canvas && canvas !== document.activeElement) {
        debugPlayController('[PlayController] Canvas not focused - focusing before lock attempt', {
          isConnected: canvas.isConnected,
        });
        canvas.focus();
      }

      debugPlayController('[PlayController] About to call tryLock()', {
        canvasConnected: canvas?.isConnected,
        timestamp: now,
      });

      // Try using safe tryLock() first - only works if PLAY context is active
      const activeContext = this.inputContextManager.getActiveContext();
      const lockSuccessful = this.inputContextManager.tryLock(canvas);

      debugPlayController('[PlayController] After tryLock() call', {
        lockSuccessful,
        activeContext,
        timestamp: now,
      });

      if (!lockSuccessful) {
        // Lock deferred - set PENDING_LOCK for retry on next input
        if (this.pendingLockState !== 'PENDING_LOCK') {
          this.pendingLockState = 'PENDING_LOCK';
          debugPlayController('[PlayController] Lock pending - will retry on next input', {
            activeContext,
            isPlayActive: this.isPlayActive,
            timestamp: now,
          });
        }
        return;
      }

      // Lock was attempted successfully
      this.pendingLockState = 'IDLE';
      debugPlayController('[PlayController] Lock attempt succeeded', { 
        timestamp: now,
        pointerLockElement: (document as any).pointerLockElement ? 'LOCKED' : 'NOT_LOCKED',
      });

    } catch (error: unknown) {
      // ─ GRACEFUL: Never crash on pointer lock errors ─
      console.error('[PlayController] Pointer lock error (gracefully handled)', {
        errorMessage: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
        timestamp: Engine.time.now(),
      });
      
      // Set PENDING_LOCK for retry
      this.pendingLockState = 'PENDING_LOCK';
    }
  }

  private onPointerLockChange(): void {
    const wasLocked = this.mouseLocked;
    this.syncCursorState();

    if (this.mouseLocked && !wasLocked) {
      this.dragLookActive = false;
      this.lastPointerPosition = null;
    }

    if (this.mouseLocked) {
      infoPlayController('[Play] Mouse locked');
    } else {
      infoPlayController('[Play] Mouse unlocked');
    }
    gameBus.emit('stateMutation', {
      source: 'PlayController',
      path: 'playController.pointerLock',
      changedCount: 1,
    });
  }

  setMoveSpeed(speed: number): void {
    this.moveSpeed = speed;
  }

  setRotationSpeed(speed: number): void {
    this.rotationSpeed = speed;
  }

  bind(entityId: string | null): void {
    this.boundEntityId = entityId;
    if (entityId !== null) {
      this.isPlayActive = true;
      this.subscribeLocalPlayerHits();
      if (!this._movementTechniquesRegistered) {
        registerMovementTechniques(entityId, this._movementTechniques);
        this._movementTechniquesRegistered = true;
      } else {
        registerMovementTechniques(entityId, this._movementTechniques);
      }
    }
    gameBus.emit('stateMutation', {
      source: 'PlayController',
      path: 'playController.boundEntityId',
      changedCount: 1,
    });
  }

  /**
   * Shake the camera when the LOCAL PLAYER is hit.
   *
   * `ENTITY_HIT` is the player-damage signal — `CombatSystem` routes it to
   * the hit feedback for the same reason — and the target id is compared
   * against the bound entity, so a hit on a MOB never shakes the player's
   * camera. The damage→trauma mapping lives here and nowhere else:
   * `amount / TRAUMA_FULL_HIT_DAMAGE`, clamped. A hit for 3 trauma is a
   * knock; a 50-damage hit saturates.
   *
   * Subscribed once per bind and released on disable — the same disposal
   * discipline as every other listener this class owns.
   */
  private subscribeLocalPlayerHits(): void {
    if (this.hitUnsub !== null) return;
    this.hitUnsub = gameBus.on('ENTITY_HIT', (payload) => {
      if (payload.targetId !== this.boundEntityId) return;
      const amount = Number.isFinite(payload.amount) ? payload.amount : 0;
      if (amount <= 0) return;
      this.addCameraTrauma(Math.min(1, amount / TRAUMA_FULL_HIT_DAMAGE));
    });
  }

  getDiagnostics(): Record<string, unknown> {
    return {
      status: this.enabled ? 'active' : 'idle',
      active: this.enabled,
      metrics: {
        mouseLocked: this.mouseLocked,
        boundEntityId: this.boundEntityId,
        pressedKeyCount: this.keys.size,
        totalKeyDownCount: this.totalKeyDownCount,
        dragLookActive: this.dragLookActive,
        enableMouseLock: this.enableMouseLock,
        lookRotation: this.getViewRotation(),
      },
    };
  }

  getBoundEntityId(): string | null {
    return this.boundEntityId;
  }

  setViewRotation(rotation: { x: number; y: number; z: number }): void {
    this.lookRotation = {
      x: rotation.x,
      y: rotation.y,
      z: rotation.z,
    };
    if (!this.freelookActive && !this.freelookRealigning) {
      this.movementHeadingYaw = rotation.y;
    }
  }

  /**
   * The view rotation the CAMERA consumes, with the trauma shake applied.
   *
   * THE SEAM (deliberate): this is the rotation `syncCameraToLocalPlayerEntity`
   * reads, while `getMovementInput()` reads `lookRotation` DIRECTLY. Applying
   * the shake therefore shakes the AIM — the camera the shots follow — without
   * ever adding to the movement vector, so a heavy hit never changes where the
   * player runs. The movement payload's yaw/pitch stay clean on purpose.
   *
   * With trauma at zero this returns the raw look rotation, so a settled
   * camera is exactly the authored one — no permanent offset, no drift.
   */
  getViewRotation(): { x: number; y: number; z: number } {
    const shake = computeTraumaShakeOffset(this.trauma, this.traumaTick);
    return {
      x: this.lookRotation.x + shake.pitch,
      y: this.lookRotation.y + shake.yaw,
      z: this.lookRotation.z,
    };
  }

  /**
   * Add camera trauma from an impact, in [0,1].
   *
   * The public door for the damage path: `ENTITY_HIT` on the local player
   * calls it below, and any future source (an explosion, a boss slam) calls it
   * directly. The damage→strength mapping lives at the CALLER, because only
   * the caller knows whether 12 damage was a graze or a finisher.
   */
  addCameraTrauma(amount: number): void {
    this.trauma = addTraumaAmount(this.trauma, amount);
  }

  /** Current trauma level, for the debug overlay and for tests. */
  getCameraTrauma(): number {
    return clampTrauma(this.trauma);
  }

  /**
   * Install (or clear) the stamina gate the sprint intent passes through.
   *
   * The gate decides nothing about WHY it blocks — it only answers the two
   * questions this controller has per frame: "tick this intent" and "may the
   * published intent say sprint?". The world coordinator installs the gate on
   * Aurelia-style launches and clears it on anything where stamina does not
   * exist, so a mode leaving the frontier cannot leave a drained pool blocking
   * a sprint that has no pool.
   */
  setSprintGate(gate: SprintStaminaGate | null): void {
    this.sprintGate = gate;
  }

  getMovementInput(): {
    forward: boolean;
    backward: boolean;
    left: boolean;
    right: boolean;
    jump: boolean;
    sprint: boolean;
    crouch: boolean;    /**
     * Analog speed scale, 0..1. Keyboard input is always 1 (a key has no
     * magnitude); the touch stick contributes its deadzone-remapped radial
     * magnitude. Consumed by the movement solvers on BOTH sides — client
     * prediction and the authoritative server — so a half-deflected stick
     * walks at half speed instead of full speed, and the two sides agree.
     */
    moveMagnitude: number;
    movementIntent: {
      jump: boolean;
      crouch: boolean;
    };
    yaw: number;
    pitch: number;
  } {
    // While a skill is being channeled the player stands still: return a
    // zeroed input so neither prediction nor the server sees movement.
    if (this.movementInputLocked) {
      return {
        forward: false, backward: false, left: false, right: false,
        jump: false, sprint: false, crouch: false,
        moveMagnitude: 0,
        movementIntent: { jump: false, crouch: false },
        yaw: 0, pitch: 0,
      };
    }
    const jump = this.isActionActive('jump') || this.virtualJumpPressed;
    const crouch = this.isActionActive('crouch');
    const keyboardForward = this.isActionActive('move_forward');
    const keyboardBackward = this.isActionActive('move_backward');
    const keyboardLeft = this.isActionActive('move_left');
    const keyboardRight = this.isActionActive('move_right');
    const stick = this.moveStickAxis;
    // Thresholds on the REMAPPED axis, so a stick barely outside the deadzone
    // already registers as a direction (at a low magnitude) instead of
    // snapping from nothing to full speed at the old 0.2 raw threshold.
    const touchForward = stick.y < -0.001;
    const touchBackward = stick.y > 0.001;
    const touchLeft = stick.x < -0.001;
    const touchRight = stick.x > 0.001;
    const keyboardActive = keyboardForward || keyboardBackward || keyboardLeft || keyboardRight;
    return {
      forward: keyboardForward || touchForward,
      backward: keyboardBackward || touchBackward,
      left: keyboardLeft || touchLeft,
      right: keyboardRight || touchRight,
      jump,
      sprint: this.isActionActive('sprint'),
      crouch,
      moveMagnitude: resolveMoveMagnitude(keyboardActive, stick.magnitude),
      movementIntent: {
        jump,
        crouch,
      },
      // Raw `lookRotation`, deliberately NOT smoothed.
      //
      // DO NOT put a spring here, even though `feel/SpringDamper` exists and the
      // camera would tolerate one. `yaw`/`pitch` from this method are the payload
      // of `playerMovementInputCaptured`, which is what multiplayer prediction and
      // reconciliation consume. Smoothing the emitted angle makes it LAG the
      // camera that is actually on screen, so the client predicts movement along
      // an older heading than the player is looking along; the predicted position
      // and the rendered camera disagree, drift crosses
      // `reconciliationDriftThreshold`, and reconciliation snaps the player back.
      //
      // The reported symptom was "I get yanked away, and W walks me backwards or
      // sideways" — which is that reconciliation fight, not a movement bug.
      //
      // The general rule this encodes: a spring may smooth anything that only
      // affects the CAMERA, and nothing that feeds the input payload. FOV
      // impulses and camera position follow use springs; this does not.
      // Movement heading is decoupled from camera look while freelooking (or
      // while realigning after release); otherwise it tracks the look.
      yaw: this.movementHeadingYaw,
      pitch: this.lookRotation.x,
    };
  }


  isCrouching(): boolean {
    return this.isActionActive('crouch');
  }

  isMouseLocked(): boolean {
    return this.mouseLocked;
  }

  beginPlaySessionPointerCapture(): void {
    if (!this.enableMouseLock) return;
    const canvas = this.canvas?.isConnected
      ? this.canvas
      : (document.querySelector('canvas') as HTMLCanvasElement | null);
    if (!canvas || !canvas.isConnected || canvas.ownerDocument !== document || document.visibilityState !== 'visible') return;
    if (canvas.tabIndex < 0) {
      canvas.tabIndex = 0;
      canvas.setAttribute('tabindex', String(canvas.tabIndex));
    }
    if (canvas !== document.activeElement) canvas.focus();
    this.inputContextManager.forceSetContext('game');
    setContext('game');
    const lockRequested = this.inputContextManager.requestPointerLock(canvas);
    this.pendingLockState = lockRequested ? 'IDLE' : 'PENDING_LOCK';
  }

  requestPointerLock(target?: EventTarget | null): void {
    if (!this.enabled || !this.enableMouseLock) return;
    void target;
    const canvasElement = this.canvas?.isConnected && this.canvas instanceof HTMLCanvasElement
      ? this.canvas
      : document.querySelector<HTMLCanvasElement>('canvas[data-engine-canvas="true"]');
    if (!canvasElement || !canvasElement.isConnected || canvasElement.ownerDocument !== document || document.visibilityState !== 'visible') return;
    if (canvasElement.tabIndex < 0) {
      canvasElement.tabIndex = 0;
      canvasElement.setAttribute('tabindex', String(canvasElement.tabIndex));
    }
    if (canvasElement !== document.activeElement) canvasElement.focus();
    this.inputContextManager.requestPointerLock(canvasElement);
  }

  /**
   * Apply a look delta.
   *
   * `applyMouseSettings` is false for the TOUCH look path, which has already
   * applied the touch sensitivity and the touch Y-invert before getting here;
   * letting the mouse knobs run again would scale the same delta twice and
   * invert it against the player's mouse preference.
   */
  private applyLookDelta(movementX: number, movementY: number, applyMouseSettings = true): void {
    // The settings panel's mouse knobs, read here rather than cached on the
    // controller: a sensitivity or invert change takes effect on the next
    // pointer move instead of at the next launch, and the settings store is
    // cached, so this is a map lookup rather than a localStorage parse.
    const look = applyMouseSettings ? loadSettingsState() : null;
    const next = applyLookDeltaToRotation(this.lookRotation.x, this.lookRotation.y, movementX, movementY, {
      rotationSpeed: this.rotationSpeed,
      sensitivity: look?.mouseSensitivity,
      invertY: look?.invertMouseY,
      invertX: look?.invertMouseX,
    });
    let yaw = next.yaw;
    let pitch = next.pitch;
    if (this.freelookActive && this.lockedHeadingYaw !== null) {
      const min = this.lockedHeadingYaw - this.freelookYawLimit;
      const max = this.lockedHeadingYaw + this.freelookYawLimit;
      yaw = Math.max(min, Math.min(max, yaw));
    } else {
      // Normal mode: movement heading follows the look.
      this.movementHeadingYaw = yaw;
    }
    this.lookRotation.x = pitch;
    this.lookRotation.y = yaw;
  }

  /**
   * True when the combo bound to `actionId` is currently held.
   *
   * The held state is two sets of key identities — `keys` (`event.key`) and
   * `keyCodes` (`event.code`) — so a binding is checked against both. A combo
   * carrying a modifier is evaluated against those sets too, because a
   * modifier is itself a key the sets record: when Shift goes down its
   * identity lands in `keys`, so `Shift+G` is answerable as "KeyG held AND
   * Shift held". Skipping modifier combos here (the previous behaviour) turned
   * every action a player bound to a chord into a control that showed a
   * binding and never fired — the conflict UI offered exactly such chords.
   *
   * Event-shaped checks (a keydown that has just arrived, with its modifiers
   * attached) use `isActionBindingActive`, which can read them off the event.
   */
  private isActionActive(actionId: string): boolean {
    for (const combo of getBinding(actionId)) {
      if (!this.keyCodes.has(combo.code) && !this.keys.has(keyForCode(combo.code))) continue;
      if (combo.shift && !this.keyCodes.has('ShiftLeft') && !this.keyCodes.has('ShiftRight') && !this.keys.has('Shift')) continue;
      if (combo.ctrl && !this.keyCodes.has('ControlLeft') && !this.keyCodes.has('ControlRight') && !this.keys.has('Control')) continue;
      if (combo.meta && !this.keyCodes.has('MetaLeft') && !this.keyCodes.has('MetaRight') && !this.keys.has('Meta')) continue;
      return true;
    }
    return false;
  }

  private setupVirtualTouchControls(): void {
    if (!this.useVirtualTouchControls || this.virtualStickDom) {
      return;
    }

    // Re-read the touch preferences on every build, so a change in the
    // settings panel takes effect on the next resize/rebuild rather than at
    // the next reload — and so the first build after a settings edit is
    // correct too (this runs on enable() and on every resize).
    const settings = loadSettingsState();
    this.touchSettings = {
      joystickStyle: settings.joystickStyle === 'Dynamic' ? 'Dynamic' : 'Fixed',
      touchSensitivity: Number.isFinite(settings.touchSensitivity) ? settings.touchSensitivity : 1,
      invertTouchYAxis: settings.invertTouchYAxis === true,
    };

    const root = document.createElement('div');
    const movePad = document.createElement('div');
    const moveThumb = document.createElement('div');
    const lookPad = document.createElement('div');
    const lookThumb = document.createElement('div');
    const actionStack = document.createElement('div');
    const jumpButton = document.createElement('button');
    const shootButton = document.createElement('button');
    const actionBar = document.createElement('div');
    const heldActionButtons = new Set<HTMLButtonElement>();

    const viewportMin = Math.min(window.innerWidth || 360, window.innerHeight || 640);
    const padSize = Math.round(Math.max(96, Math.min(140, viewportMin * 0.26)));
    const thumbSize = Math.round(Math.max(34, Math.min(58, padSize * 0.44)));
    const actionSize = Math.round(Math.max(56, Math.min(84, padSize * 0.62)));
    const actionBtnSize = Math.round(Math.max(44, Math.min(58, viewportMin * 0.115)));
    const slotBtnSize = Math.round(Math.max(32, Math.min(42, viewportMin * 0.085)));
    const bottomInset = Math.round(Math.max(14, Math.min(28, viewportMin * 0.04)));
    const sideInset = Math.round(Math.max(12, Math.min(24, viewportMin * 0.035)));
    // A 44px minimum tap target is the platform guideline, not taste: below
    // it a thumb misses and the game reads the miss as "the button doesn't
    // work". Every button on this bar is at least 44px in its smaller
    // dimension or carries a padded hit area.
    const minTapTarget = 44;

    root.style.cssText = [
      'position:fixed',
      `left:${sideInset}px`,
      `right:${sideInset}px`,
      `bottom:${bottomInset}px`,
      'display:flex',
      'justify-content:space-between',
      'align-items:flex-end',
      'pointer-events:none',
      'z-index:1200',
      'user-select:none',
      '-webkit-user-select:none',
      '-webkit-touch-callout:none',
    ].join(';');

    const basePadStyle = [
      `width:${padSize}px`,
      `height:${padSize}px`,
      'border-radius:50%',
      'border:2px solid rgba(255,255,255,0.34)',
      'background:radial-gradient(circle at 32% 30%, rgba(255,255,255,0.18) 0%, rgba(255,255,255,0.08) 32%, rgba(0,0,0,0.22) 100%)',
      'box-shadow:0 10px 24px rgba(0,0,0,0.35), inset 0 0 16px rgba(0,0,0,0.32)',
      'position:relative',
      'pointer-events:auto',
      'touch-action:none',
    ].join(';');

    const baseThumbStyle = [
      `width:${thumbSize}px`,
      `height:${thumbSize}px`,
      'border-radius:50%',
      'background:linear-gradient(180deg, rgba(255,255,255,0.78) 0%, rgba(220,225,230,0.36) 100%)',
      'box-shadow:0 6px 18px rgba(0,0,0,0.32)',
      'position:absolute',
      'left:50%',
      'top:50%',
      'transform:translate(-50%, -50%)',
    ].join(';');

    movePad.style.cssText = `${basePadStyle};border-color:rgba(157,234,193,0.55);`;
    lookPad.style.cssText = `${basePadStyle};border-color:rgba(168,202,255,0.55);`;
    moveThumb.style.cssText = baseThumbStyle;
    lookThumb.style.cssText = baseThumbStyle;

    movePad.appendChild(moveThumb);
    lookPad.appendChild(lookThumb);

    // ── Dynamic joystick: the pads spawn where the finger lands ────────────
    // In Dynamic mode the fixed pads are only a size/shape template. Two
    // transparent zones (left half for movement, right half for looking)
    // receive the touch, position the pad under the finger — clamped on
    // screen by `clampDynamicPadCenter` — and hide it again on release.
    const dynamic = this.touchSettings.joystickStyle === 'Dynamic';
    const moveZone = document.createElement('div');
    const lookZone = document.createElement('div');
    const zoneStyle = [
      'position:absolute',
      'top:0',
      'bottom:0',
      'width:50%',
      'pointer-events:auto',
      'touch-action:none',
    ].join(';');
    moveZone.style.cssText = `${zoneStyle};left:0;`;
    lookZone.style.cssText = `${zoneStyle};right:0;`;
    if (dynamic) {
      movePad.style.display = 'none';
      lookPad.style.display = 'none';
      movePad.style.pointerEvents = 'none';
      lookPad.style.pointerEvents = 'none';
      root.appendChild(moveZone);
      root.appendChild(lookZone);
    }
    root.appendChild(movePad);
    root.appendChild(lookPad);

    actionStack.style.cssText = [
      'position:absolute',
      'right:0',
      `bottom:${padSize + 10}px`,
      'display:flex',
      'flex-direction:column',
      'gap:10px',
      'align-items:flex-end',
      'pointer-events:none',
    ].join(';');

    const baseActionButtonStyle = [
      `width:${actionSize}px`,
      `height:${actionSize}px`,
      'border-radius:999px',
      'border:2px solid rgba(255,255,255,0.48)',
      'font:700 12px/1 system-ui, sans-serif',
      'letter-spacing:0.8px',
      'color:rgba(255,255,255,0.96)',
      'backdrop-filter:blur(2px)',
      'box-shadow:0 10px 22px rgba(0,0,0,0.34)',
      'touch-action:none',
      'pointer-events:auto',
      'user-select:none',
      '-webkit-user-select:none',
    ].join(';');

    jumpButton.type = 'button';
    jumpButton.textContent = 'JUMP';
    jumpButton.style.cssText = `${baseActionButtonStyle};background:linear-gradient(180deg, rgba(37,104,190,0.82) 0%, rgba(20,59,112,0.84) 100%);`;

    shootButton.type = 'button';
    shootButton.textContent = 'SHOOT';
    shootButton.style.cssText = `${baseActionButtonStyle};background:linear-gradient(180deg, rgba(199,66,50,0.88) 0%, rgba(124,32,24,0.9) 100%);`;

    actionStack.appendChild(jumpButton);
    actionStack.appendChild(shootButton);

    // ── The action bar: every non-movement key, as a touch button ──────────
    // Each button carries the key it stands in for and dispatches a real
    // KeyboardEvent for it (see `touchActionBar`). There is deliberately no
    // per-action logic here: the live handlers stay the single source of
    // truth, so a remapped key cannot leave a dead button behind.
    // Layout (position/inset/max-width) belongs to the WRAP above; the grid
    // itself only declares its columns and gap.
    actionBar.style.cssText = [
      'display:grid',
      'grid-template-columns:repeat(3, 1fr)',
      `gap:6px`,
      'pointer-events:auto',
      'touch-action:none',
    ].join(';');
    // A stable hook for tests and for the touch audit: a layout change must
    // not be able to silently drop the whole bar.
    actionBar.dataset['hudTouch'] = 'action-bar';

    // ── The collapse toggle ────────────────────────────────────────────────
    // Twelve action buttons plus nine slots no longer fit a landscape phone
    // next to the jump/shoot stack, so the grid folds behind one more
    // 44px target. It starts FOLDED on a short viewport (a landscape phone,
    // where the bar would otherwise cover the game) and open on a tall one.
    const keysToggle = document.createElement('button');
    keysToggle.type = 'button';
    keysToggle.textContent = 'KEYS';
    keysToggle.title = 'Show / hide the action buttons';
    keysToggle.dataset['hudTouch'] = 'action-bar-toggle';
    keysToggle.style.cssText = [
      `min-width:${actionBtnSize}px`,
      `min-height:${Math.max(minTapTarget, actionBtnSize)}px`,
      'padding:6px 10px',
      'border-radius:10px',
      'border:1px solid rgba(255,255,255,0.32)',
      'background:linear-gradient(180deg, rgba(28,32,40,0.82) 0%, rgba(14,17,22,0.86) 100%)',
      'font:700 10px/1.1 system-ui, sans-serif',
      'letter-spacing:0.6px',
      'color:rgba(255,255,255,0.92)',
      'box-shadow:0 6px 14px rgba(0,0,0,0.32)',
      'touch-action:none',
      'pointer-events:auto',
      'user-select:none',
      '-webkit-user-select:none',
    ].join(';');
    let barExpanded = Math.min(window.innerWidth, window.innerHeight) >= 500;
    const applyBarExpanded = (): void => {
      actionBar.style.display = barExpanded ? 'grid' : 'none';
      keysToggle.textContent = barExpanded ? 'KEYS ▾' : 'KEYS';
    };
    keysToggle.addEventListener('click', () => {
      barExpanded = !barExpanded;
      applyBarExpanded();
    });
    applyBarExpanded();

    // The toggle sits OUTSIDE the grid (a grid child would be re-flowed by
    // it), in its own column above the bar.
    const actionBarWrap = document.createElement('div');
    actionBarWrap.dataset['hudTouch'] = 'action-bar-wrap';
    actionBarWrap.style.cssText = [
      'position:absolute',
      'right:0',
      `bottom:${padSize + actionSize + 20}px`,
      'display:flex',
      'flex-direction:column',
      'align-items:flex-end',
      'gap:6px',
      'pointer-events:none',
      'touch-action:none',
      'max-width:calc(100vw - 24px)',
    ].join(';');
    actionBarWrap.appendChild(keysToggle);
    actionBarWrap.appendChild(actionBar);

    root.appendChild(actionBarWrap);

    const actionButtonFace = (button: TouchActionButton): HTMLButtonElement => {
      const el = document.createElement('button');
      el.type = 'button';
      el.textContent = button.label;
      el.title = button.title;
      el.dataset['touchAction'] = button.id;
      el.style.cssText = [
        `min-width:${actionBtnSize}px`,
        `min-height:${Math.max(minTapTarget, actionBtnSize)}px`,
        'padding:6px 8px',
        'border-radius:10px',
        `border:1px solid rgba(255,255,255,0.32)`,
        'background:linear-gradient(180deg, rgba(28,32,40,0.82) 0%, rgba(14,17,22,0.86) 100%)',
        'font:700 10px/1.1 system-ui, sans-serif',
        'letter-spacing:0.6px',
        'color:rgba(255,255,255,0.92)',
        'box-shadow:0 6px 14px rgba(0,0,0,0.32)',
        'touch-action:none',
        'pointer-events:auto',
        'user-select:none',
        '-webkit-user-select:none',
      ].join(';');
      return el;
    };

    // Actions first (3×4), then the slot digits in their own compact rows.
    // Resolved from the LIVE bindings, so a rebind changes the bar on its next
    // build rather than silently keeping the old key.
    for (const button of getTouchActionButtons()) {
      actionBar.appendChild(actionButtonFace(button));
    }

    root.appendChild(actionStack);
    document.body.appendChild(root);

    this.virtualStickDom = {
      root,
      movePad,
      moveThumb,
      lookPad,
      lookThumb,
      actionStack,
      jumpButton,
      shootButton,
      actionBar,
      heldActionButtons,
    };
    this.moveStickRadius = padSize / 2;
    this.lookStickRadius = padSize / 2;

    const onResize = () => {
      this.resetVirtualTouchState();
      this.teardownVirtualTouchControls();
      this.setupVirtualTouchControls();
    };

    /**
     * Bind one stick.
     *
     * Fixed style: the pad itself is the hit area and never moves.
     * Dynamic style: `zone` is a full-height half-screen hit area; the pad is
     * positioned under the finger (clamped on screen) for the duration of the
     * touch and hidden again on release. Both share the same axis maths —
     * only "where is the centre" differs.
     */
    const bindStick = (
      pad: HTMLDivElement,
      thumb: HTMLDivElement,
      isMoveStick: boolean,
      zone?: HTMLDivElement,
    ) => {
      const hitArea = zone ?? pad;
      const onPointerDown = (event: PointerEvent) => {
        if (event.pointerType !== 'touch') {
          return;
        }
        event.preventDefault();
        hitArea.setPointerCapture(event.pointerId);
        let center: { x: number; y: number } | null;
        if (zone) {
          // Dynamic: the centre IS the finger, clamped so the whole pad stays
          // on screen — a centre the thumb cannot see is a centre it cannot
          // measure against.
          center = clampDynamicPadCenter(
            event.clientX,
            event.clientY,
            pad.offsetWidth / 2 || this.moveStickRadius,
            window.innerWidth,
            window.innerHeight,
            bottomInset,
          );
          pad.style.left = `${center.x - pad.offsetWidth / 2}px`;
          pad.style.top = `${center.y - pad.offsetHeight / 2}px`;
          pad.style.right = 'auto';
          pad.style.bottom = 'auto';
          pad.style.display = 'block';
        } else {
          center = this.readPadCenter(pad);
        }
        if (!center) {
          return;
        }
        if (isMoveStick) {
          this.moveStickPointerId = event.pointerId;
          this.moveStickCenter = center;
        } else {
          this.lookStickPointerId = event.pointerId;
          this.lookStickCenter = center;
        }
        this.updateStickFromPointer(event, thumb, isMoveStick);
      };

      const onPointerMove = (event: PointerEvent) => {
        const activePointerId = isMoveStick ? this.moveStickPointerId : this.lookStickPointerId;
        if (activePointerId !== event.pointerId) {
          return;
        }
        event.preventDefault();
        this.updateStickFromPointer(event, thumb, isMoveStick);
      };

      const onPointerUp = (event: PointerEvent) => {
        const activePointerId = isMoveStick ? this.moveStickPointerId : this.lookStickPointerId;
        if (activePointerId !== event.pointerId) {
          return;
        }
        event.preventDefault();
        if (zone) {
          pad.style.display = 'none';
        }
        this.resetStick(thumb, isMoveStick);
      };

      hitArea.addEventListener('pointerdown', onPointerDown, { passive: false });
      hitArea.addEventListener('pointermove', onPointerMove, { passive: false });
      hitArea.addEventListener('pointerup', onPointerUp, { passive: false });
      hitArea.addEventListener('pointercancel', onPointerUp, { passive: false });
      this.virtualStickDisposers.push(() => {
        hitArea.removeEventListener('pointerdown', onPointerDown);
        hitArea.removeEventListener('pointermove', onPointerMove);
        hitArea.removeEventListener('pointerup', onPointerUp);
        hitArea.removeEventListener('pointercancel', onPointerUp);
      });
    };

    bindStick(movePad, moveThumb, true, dynamic ? moveZone : undefined);
    bindStick(lookPad, lookThumb, false, dynamic ? lookZone : undefined);

    const bindActionButton = (
      button: HTMLButtonElement,
      onPress: () => void,
      onRelease: () => void,
    ) => {
      const onPointerDown = (event: PointerEvent) => {
        if (event.pointerType !== 'touch') {
          return;
        }
        event.preventDefault();
        button.setPointerCapture(event.pointerId);
        onPress();
      };

      const onPointerUp = (event: PointerEvent) => {
        event.preventDefault();
        onRelease();
      };

      button.addEventListener('pointerdown', onPointerDown, { passive: false });
      button.addEventListener('pointerup', onPointerUp, { passive: false });
      button.addEventListener('pointercancel', onPointerUp, { passive: false });
      button.addEventListener('pointerleave', onPointerUp, { passive: false });
      this.virtualStickDisposers.push(() => {
        button.removeEventListener('pointerdown', onPointerDown);
        button.removeEventListener('pointerup', onPointerUp);
        button.removeEventListener('pointercancel', onPointerUp);
        button.removeEventListener('pointerleave', onPointerUp);
      });
    };

    bindActionButton(
      jumpButton,
      () => {
        this.virtualJumpPressed = true;
      },
      () => {
        this.virtualJumpPressed = false;
      },
    );

    bindActionButton(
      shootButton,
      () => {
        this.virtualShootPressed = true;
        this.lastVirtualShootAt = 0;
        this.triggerVirtualShoot();
      },
      () => {
        this.virtualShootPressed = false;
      },
    );

    // ── The non-movement action keys ────────────────────────────────────────
    // One button per key, dispatching the key itself. A held button is
    // tracked so a teardown mid-press releases it: an unreleased synthetic
    // Shift is a player who sprints forever with no finger on the screen.
    for (const button of getTouchActionButtons()) {
      const el = actionBar.querySelector<HTMLButtonElement>(`[data-touch-action="${button.id}"]`);
      if (!el) continue;
      bindActionButton(
        el,
        () => {
          heldActionButtons.add(el);
          dispatchTouchActionKey(button, 'down');
        },
        () => {
          heldActionButtons.delete(el);
          dispatchTouchActionKey(button, 'up');
        },
      );
    }

    window.addEventListener('resize', onResize);
    this.virtualStickDisposers.push(() => window.removeEventListener('resize', onResize));
  }

  /**
   * Release every held touch key.
   *
   * Called from `resetVirtualTouchState`, which runs on disable(), on
   * `ENGINE_RESET`, and on entering fly mode — every path where the touch DOM
   * can go away while a hold button is still down. Without this the synthetic
   * keyup never fires and the key latches in `PlayController.keys` /
   * `Scoreboard` / the sprint check: a stuck sprint is the classic symptom.
   */
  private releaseHeldTouchKeys(): void {
    const dom = this.virtualStickDom;
    if (!dom) return;
    for (const el of dom.heldActionButtons) {
      const id = el.dataset['touchAction'];
      const button = getTouchActionButtons().find((candidate) => candidate.id === id);
      if (button) dispatchTouchActionKey(button, 'up');
    }
    dom.heldActionButtons.clear();
  }

  private teardownVirtualTouchControls(): void {
    this.releaseHeldTouchKeys();
    while (this.virtualStickDisposers.length > 0) {
      this.virtualStickDisposers.pop()?.();
    }
    if (this.virtualStickDom?.root.parentElement) {
      this.virtualStickDom.root.parentElement.removeChild(this.virtualStickDom.root);
    }
    this.virtualStickDom = null;
  }

  private resetVirtualTouchState(): void {
    this.releaseHeldTouchKeys();
    this.moveStickAxis = { x: 0, y: 0, magnitude: 0 };
    this.lookStickAxis = { x: 0, y: 0 };
    this.virtualJumpPressed = false;
    this.virtualShootPressed = false;
    this.lastVirtualShootAt = 0;
    this.moveStickPointerId = null;
    this.lookStickPointerId = null;
    this.moveStickCenter = null;
    this.lookStickCenter = null;
    if (this.virtualStickDom) {
      this.virtualStickDom.moveThumb.style.transform = 'translate(-50%, -50%)';
      this.virtualStickDom.lookThumb.style.transform = 'translate(-50%, -50%)';
    }
  }

  private readPadCenter(pad: HTMLDivElement): { x: number; y: number } | null {
    const rect = pad.getBoundingClientRect();
    if (!Number.isFinite(rect.left) || !Number.isFinite(rect.top)) {
      return null;
    }
    return {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    };
  }

  private updateStickFromPointer(event: PointerEvent, thumb: HTMLDivElement, isMoveStick: boolean): void {
    const center = isMoveStick ? this.moveStickCenter : this.lookStickCenter;
    if (!center) {
      return;
    }
    const radius = isMoveStick ? this.moveStickRadius : this.lookStickRadius;
    const dx = event.clientX - center.x;
    const dy = event.clientY - center.y;
    const length = Math.hypot(dx, dy);
    const clampedLength = Math.min(length, radius);
    const nx = length > 0 ? dx / length : 0;
    const ny = length > 0 ? dy / length : 0;
    const axisX = (nx * clampedLength) / radius;
    const axisY = (ny * clampedLength) / radius;

    // The thumb tracks the RAW offset — it must sit under the finger, or the
    // stick reads as lying about where it was touched.
    const thumbTravel = radius * this.virtualStickThumbTravelRatio;
    const thumbX = axisX * thumbTravel;
    const thumbY = axisY * thumbTravel;
    thumb.style.transform = `translate(calc(-50% + ${thumbX}px), calc(-50% + ${thumbY}px))`;

    if (isMoveStick) {
      // The move stick stores the DEADZONE-REMAPPED axis: its magnitude is
      // the analog speed the stick is asking for, and the direction booleans
      // read their thresholds off the same remapped values. It used to store
      // the raw offset, which is why the booleans were the only thing the
      // stick could ever express.
      this.moveStickAxis = applyRadialDeadzone(axisX, axisY, VIRTUAL_STICK_MOVE_DEADZONE);
    } else {
      // The look stick keeps the raw axis: its deadzone and response curve
      // are applied in `update()` where the pixel rate is known.
      this.lookStickAxis = { x: axisX, y: axisY };
    }
  }

  private resetStick(thumb: HTMLDivElement, isMoveStick: boolean): void {
    thumb.style.transform = 'translate(-50%, -50%)';
    if (isMoveStick) {
      this.moveStickPointerId = null;
      this.moveStickCenter = null;
      this.moveStickAxis = { x: 0, y: 0, magnitude: 0 };
      return;
    }
    this.lookStickPointerId = null;
    this.lookStickCenter = null;
    this.lookStickAxis = { x: 0, y: 0 };
  }

  private triggerVirtualShoot(): void {
    const shootEvent = new MouseEvent('mousedown', {
      button: 0,
      bubbles: true,
      cancelable: true,
      clientX: window.innerWidth / 2,
      clientY: window.innerHeight / 2,
      view: window,
    });
    window.dispatchEvent(shootEvent);
  }

  releasePointerLock(): void {
    // ─ INPUT-LOCKOUT-MANAGER: Use context manager for safe release
    this.inputContextManager.releasePointerLock();
  }

  syncPointerLockState(): void {
    this.inputContextManager.syncLockState();
    this.onPointerLockChange();
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  private isReconciliationOverrideActive(): boolean {
    if (Engine.time.now() > this.reconciliationActiveUntil) {
      this.reconciliationPositionOverride = null;
      return false;
    }
    return true;
  }

  destroy(): void {
    this.disable();
    this.teardownVirtualTouchControls();
    while (this.lifecycleDisposers.length > 0) {
      this.lifecycleDisposers.pop()?.();
    }
  }
}
