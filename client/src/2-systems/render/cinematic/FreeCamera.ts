// File: client/src/2-systems/render/cinematic/FreeCamera.ts
//
// THE FREE CAMERA
// ---------------
// WASD-and-mouse exploration of the showcase, for the thing a scripted fly-through
// can never do: look at something from wherever you like. Islands you can fly up
// to, a terrain you can inspect from six metres, inhabitants you can walk up to.
//
// WHY IT LIVES HERE AND NOT IN THE INPUT SYSTEM
// ----------------------------------------------
// Because it is not a gameplay camera. It has no collision, no interaction, no
// authority: it writes a transform and nothing else. The engine's camera authority
// is the right owner for anything the simulation reads back — a fly-through that
// could be nudged by a wall or aimed by a cutscene would be a different and much
// more dangerous piece of code.
//
// CONTROL SCHEME
// --------------
//   Arrow keys / mouse   look — the arrows, NOT WASD
//   Mouse + drag         look while pointer-locked
//   PageUp / PageDown    climb / descend
//   Wheel                speed, from a crawl to 400 m/s
//   Shift (held)         sprint
//   G                    hand the camera back to the shot list
//   Esc                  end the demo
//
// WHY THERE IS A SEPARATE VERTICAL KEY
// ------------------------------------
// The arrows are all taken: up/down are forward and back, left/right are strafe.
// That left the free camera with NO way to change altitude except the mouse pitch,
// which means the sky islands — the one thing in this scene worth flying to — were
// unreachable without pointer lock, and unreachable in any automated harness.
//
// PageUp/PageDown rather than R/F or Q/E: they are outside the letter namespace
// entirely, so they cannot collide with a gameplay binding or an engine hotkey, and
// no action system that wants a printable character binds them. They are also the
// keys a browser uses to scroll, which is why `preventDefault` is called.
//
// Vertical movement is along WORLD up, not the view's up. Climbing while looking
// at the horizon should rise; tilting the view up and pressing forward should
// still fly forward, which is what view-relative vertical would do instead.
//
// WHY NOT WASD
// ------------
// The first version used WASD. It felt natural in isolation and was wrong in
// context: `C` is the engine's collision toggle and `M` its object editor, and
// those handlers still receive the keystroke, because `preventDefault()` stops the
// BROWSER acting on a key and not other JavaScript listeners from receiving it. The
// free camera is not the thing that goes wrong — the menu that opens on top of it
// is.
//
// The arrows avoid the letter namespace entirely, are never bound by an action
// system that wants a printable character, and still feel right for a camera.
//
// DELTA IS WALL-CLOCK
// -------------------
// The free camera integrates its own motion, so it is driven from the render phase
// (see `FlythroughCameraRuntime`) with a delta taken from the clock rather than
// from the engine's scaled one. That is deliberate: the demo freezes the
// simulation, and a camera that is driven by the simulation's clock would freeze
// with it.

import * as THREE from 'three';

const MIN_SPEED = 4;
const MAX_SPEED = 400;
const DEFAULT_SPEED = 70;
const SPRINT_MULTIPLIER = 5;
const MOUSE_SENSITIVITY = 0.0022;
/** Below this the pointer is considered not to be moving. */
const PITCH_LIMIT = Math.PI / 2 - 0.02;

export interface FreeCameraState {
  readonly position: { x: number; y: number; z: number };
  readonly speedMetresPerSecond: number;
  readonly pointerLocked: boolean;
  /** Whether a heightfield exists to clamp against at all. */
  readonly grounded: boolean;
}

/** Metres the free camera is held above the ground. */
const GROUND_CLEARANCE = 4;

/** Metres per second the vertical keys move, against the horizontal default. */
const VERTICAL_SPEED_RATIO = 1.6;

/**
 * Ground height at a world XZ, or null when the stage has no heightfield.
 *
 * Without this the free camera flies straight into a mountain and the frame goes
 * black — which is the first thing that happens when someone takes the camera,
 * so it is the difference between the mode being usable and being a curiosity.
 */
export type GroundHeightSampler = (x: number, z: number) => number;

export class FreeCamera {
  private readonly position = new THREE.Vector3();
  private readonly forward = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ');

  private yaw = 0;
  private pitch = 0;
  private speed = DEFAULT_SPEED;
  private active = false;
  private pointerLocked = false;
  private groundHeight: GroundHeightSampler | null = null;
  /** True when the last update was lifted by the ground clamp, for the HUD. */
  private grounded = false;

  /** Held-key state, so releasing a key cannot leave the camera drifting. */
  private readonly held = {
    forward: false,
    back: false,
    left: false,
    right: false,
    up: false,
    down: false,
    sprint: false,
  };

  /**
   * Hold or release one movement axis from ANYWHERE — a key, or a held button
   * on the touch pad.
   *
   * The touch bar's pad buttons hold: a press sets the axis, a release clears
   * it, and the same `held` record the window keys write is what `update`
   * reads — so a held button and a held key are indistinguishable to the
   * movement code. The alternative (dispatching synthetic KeyboardEvents from
   * the button) reaches the same record through a private listener, which is
   * one more hop for the same state and breaks the moment the listener is
   * passive. This is the public door the keys effectively already use.
   */
  setHeld(axis: string, held: boolean): void {
    if (axis in this.held) {
      (this.held as unknown as Record<string, boolean>)[axis] = held;
    }
  }

  /**
   * Turn the view by a drag delta, in pixels — the pad's look surface.
   *
   * Sign convention: dragging right turns right (positive dx), dragging down
   * turns up-view... no — down drag looks DOWN is the usual camera convention
   * and the one the mouse uses, so a positive dy looks down. The pitch clamp is
   * applied inside `look`, not here, so 10 000 px of drag cannot flip the
   * camera over the pole.
   */
  lookDelta(deltaX: number, deltaY: number): void {
    this.look(deltaX, deltaY);
  }

  /** Current speed in m/s, for the bar's readout and the tests. */
  getSpeed(): number {
    return this.speed;
  }

  private readonly onKeyDown = (event: KeyboardEvent): boolean => {
    if (!this.active) return false;
    let handled = true;
    // Arrows and PageUp/PageDown only. See the control-scheme note: WASD put this
    // on top of the engine's `C` (collision) and `M` (object editor) bindings, and
    // no amount of preventDefault could stop those handlers from firing.
    switch (event.code) {
      case 'ArrowUp': this.held.forward = true; break;
      case 'ArrowDown': this.held.back = true; break;
      case 'ArrowLeft': this.held.left = true; break;
      case 'ArrowRight': this.held.right = true; break;
      case 'PageUp': this.held.up = true; break;
      case 'PageDown': this.held.down = true; break;
      case 'ShiftLeft': case 'ShiftRight': this.held.sprint = true; break;
      default: handled = false;
    }
    if (handled) event.preventDefault();
    return handled;
  };

  /**
   * Key RELEASE is handled by CODE, not by `key`.
   *
   * `key` is layout-dependent: on a German layout `ArrowUp` still reports `'ArrowUp'`
   * but a bound letter would not survive a modifier, because Shift+key produces a
   * different character on press than on release. `code` names the physical key and
   * is stable across layouts, modifiers and case.
   */
  private readonly onKeyUp = (event: KeyboardEvent): void => {
    switch (event.code) {
      case 'ArrowUp': this.held.forward = false; break;
      case 'ArrowDown': this.held.back = false; break;
      case 'ArrowLeft': this.held.left = false; break;
      case 'ArrowRight': this.held.right = false; break;
      case 'PageUp': this.held.up = false; break;
      case 'PageDown': this.held.down = false; break;
      case 'ShiftLeft': case 'ShiftRight': this.held.sprint = false; break;
      default: break;
    }
  };

  private readonly onMouseMove = (event: MouseEvent): void => {
    if (!this.active || !this.pointerLocked) return;
    // Cap per-event movement. A single event can carry hundreds of pixels when the
    // pointer is re-centred, and without this the camera snaps instead of turning.
    const dx = Math.max(-200, Math.min(200, event.movementX));
    const dy = Math.max(-200, Math.min(200, event.movementY));
    this.look(dx, dy);
  };

  /**
   * Turn by a pixel delta. THE ONE place yaw/pitch is written.
   *
   * Shared by the mouse (through `onMouseMove`, capped) and the touch pad's
   * drag (through `lookDelta`) so both surfaces turn at the same rate, and
   * both clamp pitch just short of the poles — 10 000 px of upward drag cannot
   * flip the camera, which is what keeps "forward" meaning forward.
   */
  private look(deltaX: number, deltaY: number): void {
    this.yaw -= deltaX * MOUSE_SENSITIVITY;
    this.pitch -= deltaY * MOUSE_SENSITIVITY;
    this.pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, this.pitch));
  }

  private readonly onWheel = (event: WheelEvent): void => {
    if (!this.active) return;
    event.preventDefault();
    const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15;
    this.speed = Math.max(MIN_SPEED, Math.min(MAX_SPEED, this.speed * factor));
  };

  /**
   * Scale the speed by a FACTOR — the touch bar's FASTER/SLOWER buttons and
   * the wheel are the same step.
   *
   * A factor rather than a direction because that is what the wheel already
   * computes (1.15 up, 1/1.15 down), and a button that invents its own step
   * would make the two surfaces drift. Nonsense factors (0, negative,
   * non-finite) are ignored rather than clamped to MIN/MAX — `nudgeSpeed(0)`
   * means "no change", and multiplying by 0 would park the camera at the
   * floor speed, which is a trap for a caller that means "unset".
   */
  nudgeSpeed(factor: number): void {
    if (!Number.isFinite(factor) || factor <= 0) return;
    this.speed = Math.max(MIN_SPEED, Math.min(MAX_SPEED, this.speed * factor));
  }

  private readonly onPointerLockChange = (): void => {
    this.pointerLocked = typeof document !== 'undefined' && document.pointerLockElement !== null;
    if (!this.pointerLocked) {
      // Releasing the pointer releases the keys too. Held flags with no way to
      // clear them are how a free camera ends up flying into the ground forever
      // after the user pressed Escape.
      this.releaseAll();
    }
  };

  constructor(private readonly domElement: HTMLElement | null) {
    if (typeof window === 'undefined') return;
    window.addEventListener('keydown', this.onKeyDown, true);
    window.addEventListener('keyup', this.onKeyUp, true);
    window.addEventListener('mousemove', this.onMouseMove, true);
    window.addEventListener('wheel', this.onWheel, { passive: false, capture: true });
    document.addEventListener('pointerlockchange', this.onPointerLockChange);
  }

  isActive(): boolean {
    return this.active;
  }

  isPointerLocked(): boolean {
    return this.pointerLocked;
  }

  /**
   * Give the camera something to not fall through.
   *
   * Null for the world stage, where the terrain is the engine's and the sampler
   * would have to come from a system this package does not own. In that case the
   * camera is unconstrained, which is a defensible trade: a missing floor is
   * inconvenient, whereas a wrong floor — one taken from the showcase while
   * flying the loaded world — would be actively misleading.
   */
  setGroundHeight(sampler: GroundHeightSampler | null): void {
    this.groundHeight = sampler;
  }

  getState(): FreeCameraState {
    return {
      position: { x: this.position.x, y: this.position.y, z: this.position.z },
      speedMetresPerSecond: this.speed * (this.held.sprint ? SPRINT_MULTIPLIER : 1),
      pointerLocked: this.pointerLocked,
      grounded: this.groundHeight !== null,
    };
  }

  /** Enter free camera, starting from wherever the cinematic camera is. */
  enter(camera: THREE.PerspectiveCamera): void {
    if (this.active) return;
    this.active = true;
    this.position.copy(camera.position);
    this.euler.setFromQuaternion(camera.quaternion, 'YXZ');
    this.yaw = this.euler.y;
    this.pitch = this.euler.x;
    this.requestPointerLock();
  }

  /** Leave, releasing every key and the pointer. */
  exit(): void {
    if (!this.active) return;
    this.active = false;
    this.releaseAll();
    if (typeof document !== 'undefined' && document.pointerLockElement !== null) {
      // Optional call: jsdom and some embedded webviews have no pointer lock at
    // all, and a demo entered from a test (or a kiosk) must not throw on exit.
    document.exitPointerLock?.();
    }
  }

  private releaseAll(): void {
    this.held.forward = false;
    this.held.back = false;
    this.held.left = false;
    this.held.right = false;
    this.held.up = false;
    this.held.down = false;
    this.held.sprint = false;
  }

  private requestPointerLock(): void {
    const element = this.domElement;
    if (element === null || typeof element.requestPointerLock !== 'function') return;
    // Promise-based in modern browsers, and it REJECTS if called too soon after
    // an exit. An unhandled rejection here surfaces as a console error that looks
    // like an engine bug, so it is swallowed deliberately — the camera still works
    // on the keyboard, which is the point.
    const result = element.requestPointerLock() as unknown;
    if (result !== null && typeof (result as Promise<void>).catch === 'function') {
      (result as Promise<void>).catch(() => {
        this.pointerLocked = false;
      });
    }
  }

  /** Called instead of the fly-through's own camera placement while active. */
  update(deltaSeconds: number, camera: THREE.PerspectiveCamera): void {
    if (!this.active) return;
    const delta = Number.isFinite(deltaSeconds) ? Math.min(deltaSeconds, 0.05) : 0;
    const speed = this.speed * (this.held.sprint ? SPRINT_MULTIPLIER : 1);

    this.euler.set(this.pitch, this.yaw, 0, 'YXZ');
    this.forward.set(0, 0, -1).applyEuler(this.euler);
    // Strife from the VIEW, not from world axes: walking with the screen while
    // facing the sky should move you sideways, not forward.
    this.right.set(1, 0, 0).applyEuler(this.euler);

    if (this.held.forward) this.position.addScaledVector(this.forward, speed * delta);
    if (this.held.back) this.position.addScaledVector(this.forward, -speed * delta);
    if (this.held.right) this.position.addScaledVector(this.right, speed * delta);
    if (this.held.left) this.position.addScaledVector(this.right, -speed * delta);

    // Vertical, along WORLD up rather than the view's up. Climbing is how you reach
    // an island; tilting the view at the horizon and pressing forward should still
    // fly you forward, which is what a view-relative vertical axis would do.
    //
    // Scaled ABOVE the horizontal default, because the horizontal speed is a
    // cruising figure chosen for looking at terrain: at 70 m/s it takes a minute and
    // a half to climb from the valley to the island band.
    const climb = speed * VERTICAL_SPEED_RATIO * delta;
    if (this.held.up) this.position.y += climb;
    if (this.held.down) this.position.y -= climb;

    // Ground clamp, applied to the RESULT of the horizontal move rather than to
    // the intent. Ordering matters: clamping before moving means a frame that
    // crosses a ridge still ends up inside it, and a clamp applied per axis would
    // let a steep slope push the camera sideways instead of holding it up.
    this.grounded = false;
    if (this.groundHeight !== null) {
      const ground = this.groundHeight(this.position.x, this.position.z);
      if (Number.isFinite(ground)) {
        const floor = ground + GROUND_CLEARANCE;
        if (this.position.y < floor) {
          this.position.y = floor;
          this.grounded = true;
        }
      }
      // A non-finite sampler result is ignored rather than treated as sea level.
      // NaN in a comparison is false, so a bad sample would otherwise leave the
      // camera unclamped and unpredictable instead of merely unguarded.
    }

    camera.position.copy(this.position);
    camera.quaternion.setFromEuler(this.euler);
  }

  dispose(): void {
    this.exit();
    if (typeof window === 'undefined') return;
    window.removeEventListener('keydown', this.onKeyDown, true);
    window.removeEventListener('keyup', this.onKeyUp, true);
    window.removeEventListener('mousemove', this.onMouseMove, true);
    window.removeEventListener('wheel', this.onWheel, true);
    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
  }
}