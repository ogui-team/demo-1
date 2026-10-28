/**
 * InventoryCharacterView
 *
 * The character at the centre of the inventory paper doll.
 *
 * WHY A COMPONENT AND NOT A BLOCK OF CODE IN `InventoryGridUI`
 *
 * The panel is a 1900-line DOM file that owns two stores, a drag-and-drop state
 * machine and a context menu. The one thing it does not own is a GPU: the paper
 * doll's job here is to be a PICTURE of the player inside a layout of slots, and
 * a `WebGLRenderer` is a completely different lifetime from a set of `div`s.
 * Rendering an avatar means a render loop, a canvas, a scene, lights, an
 * appearance subscription and a teardown that has to release all of them — none
 * of which has anything to do with `equipItem` or the satchel port. Kept apart it
 * is a unit with one job and a `dispose()`; kept inline it is a `WebGLRenderer`
 * field wedged between `_drag` and `_ghost`.
 *
 * HOW IT RENDERS
 *
 * Its OWN `THREE.WebGLRenderer`, on an OFFSCREEN canvas, blitted onto a visible
 * 2D canvas with `drawImage`. That is the `InspectorPanel` arrangement
 * (`InspectorPanel.ts:1143-1153`), and it is chosen over `MenuIdentitySystem`'s
 * "WebGL straight onto the visible canvas" for two reasons that both matter
 * here:
 *
 *   1. The visible canvas stays a 2D context, so `image-rendering: pixelated`
 *      on it actually does something. The paper doll renders at a third of its
 *      display size and scales up, which is the look the rest of the panel has.
 *   2. One `drawImage` per frame into a 2D canvas is a cheap blit; a second
 *      `WebGLRenderer` sized to the panel would allocate a full framebuffer at
 *      panel resolution.
 *
 * It does NOT reuse the world renderer or a render target. The world scene is
 * 9000 alpha-tested foliage cards under a PS1 post pipeline; handing it a
 * character as a special case would put the doll's lighting and scale under the
 * world's fog and LOD rules for no gain.
 *
 * THE CHARACTER FACES THE CAMERA
 *
 * The obvious thing for a preview is a full spin, and it is the wrong thing for
 * a paper doll. A spinning figure shows its back half the time, and "is my
 * helmet on?" is the question this widget exists to answer. So the idle motion
 * is a slow yaw SWAY around the front, and dragging turns it freely.
 *
 * ZERO LEAK: one `requestAnimationFrame` id, one `gameBus` subscription, one
 * renderer, one avatar group. `dispose()` releases all four and is safe to call
 * twice. The render loop is stopped by `stop()` and is NOT running while the
 * panel is closed — a modal that is open for 4 seconds and then closed for 6
 * minutes must not keep a GPU busy for those 6 minutes.
 */

import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/EngineRuntimeApi';
import { gameBus } from '@engine/1-kernel/core/public-api';
import {
  createAvatarGroup,
  disposeAvatarGroup,
  normalizeAvatarAppearance,
  setAvatarEquippedItem,
  type AvatarAppearance,
  type AvatarAppearanceInput,
} from '../../2-systems/gameplay/game/AvatarBuilder';

/**
 * Where the local player's avatar settings live.
 *
 * The same literal `PlayerModelSystem.ts:148` and `MenuIdentitySystem.ts:28`
 * write. NOT shared from either of those modules: both are runtime UI, and
 * importing either one here would pull an entire panel in to read one string.
 * It is a state PATH, not engine state, so duplicating the literal cannot drift
 * into a behaviour change the way a duplicated threshold can.
 */
const LOCAL_APPEARANCE_PATH = 'lobby.localPlayer.appearance';
const LEGACY_LOCAL_APPEARANCE_PATH = 'player.local.appearance';

/** Internal render size. A third of the doll, scaled up by CSS. See the header. */
const RENDER_WIDTH = 176;
const RENDER_HEIGHT = 148;

/**
 * Camera framing, in metres.
 *
 * The tallest avatar profile (`heavy`) reaches y = 1.62 + 0.19 = 1.81 and stands
 * on y = 0, so 1.81 m is the height that has to fit. At a 30° vertical FOV that
 * needs `(1.81 / 0.92) / 2 / tan(15°) ≈ 3.5 m` of standoff; 3.6 leaves a little
 * margin. The look-at is the body's midpoint, not the origin, so the figure sits
 * in the middle of the doll rather than in its lower third.
 */
const CAMERA_FOV = 30;
const CAMERA_DISTANCE = 3.6;
const LOOK_AT_Y = 0.9;

/** Idle sway amplitude (radians) and its period (ms). */
const SWAY_AMPLITUDE = 0.34;
const SWAY_PERIOD_MS = 5200;

/** Drag-to-turn sensitivity: radians per pixel of horizontal travel. */
const DRAG_RADIANS_PER_PIXEL = 0.011;

/**
 * Thrown by the constructor when the browser would not give it a WebGL context.
 *
 * A private marker class rather than a message check: it is never shown to a
 * player, and `create` must be able to tell "no context" apart from a genuine
 * bug in this file without string matching.
 */
class WebGLContextUnavailable extends Error {}

/** Reads the live local appearance. Null-safe: no state store, no appearance. */
function readLocalAppearance(): AvatarAppearanceInput | null {
  const state = Engine.getStateManagerInstance();
  if (state === null || state === undefined) return null;
  const live = state.get(LOCAL_APPEARANCE_PATH);
  if (live !== null && live !== undefined && typeof live === 'object') {
    return live as AvatarAppearanceInput;
  }
  // Before the join packet the value only exists under the legacy path. Reading
  // it here is what makes the doll show the lobby character instead of the
  // default yellow box for the frame between menu and world.
  const legacy = state.get(LEGACY_LOCAL_APPEARANCE_PATH);
  if (legacy !== null && legacy !== undefined && typeof legacy === 'object') {
    return legacy as AvatarAppearanceInput;
  }
  return null;
}

export class InventoryCharacterView {
  /** The host element. Mount this into the paper doll; it owns no siblings. */
  readonly element: HTMLDivElement;

  private readonly _canvas: HTMLCanvasElement;
  private readonly _context: CanvasRenderingContext2D | null;
  private readonly _scene: THREE.Scene;
  private readonly _camera: THREE.PerspectiveCamera;
  private readonly _glCanvas: HTMLCanvasElement;
  private readonly _renderer: THREE.WebGLRenderer;
  private readonly _unsubscribe: () => void;

  private _avatar: THREE.Group | null = null;
  private _appearanceSignature = '';
  private _loadoutSignature = '';

  private _running = false;
  private _rafId: number | null = null;

  /**
   * Yaw owned by the pointer. Kept across rebuilds so a drag in progress does
   * not snap the figure back to the front when the loadout changes underneath
   * it, which is exactly what an equip does.
   */
  private _yaw = 0;
  private _dragging = false;
  private _lastPointerX = 0;

  private _disposed = false;

  private constructor() {
    this.element = document.createElement('div');
    this.element.id = 'inv-character';
    // The panel's drag handling binds `mousedown` on `.inv-item` and the
    // click-outside handler tests `e.target === #inv-panel`, so a press on this
    // host reaches neither. It is decorative: the equipment slots beside it carry
    // every fact this one shows.
    this.element.setAttribute('aria-hidden', 'true');
    this.element.title = 'Drag to turn';

    this._canvas = document.createElement('canvas');
    this._canvas.width = RENDER_WIDTH;
    this._canvas.height = RENDER_HEIGHT;
    this.element.appendChild(this._canvas);
    this._context = this._canvas.getContext('2d');

    this._scene = new THREE.Scene();
    // Transparent, so the doll's own backdrop shows through and the figure is
    // composited into the paper doll rather than sitting in a black box.
    this._scene.background = null;

    this._camera = new THREE.PerspectiveCamera(
      CAMERA_FOV,
      RENDER_WIDTH / RENDER_HEIGHT,
      0.1,
      20,
    );
    this._camera.position.set(0, LOOK_AT_Y, CAMERA_DISTANCE);
    this._camera.lookAt(0, LOOK_AT_Y, 0);

    this._scene.add(new THREE.AmbientLight(0xffffff, 0.75));
    const key = new THREE.DirectionalLight(0xffffff, 1.15);
    key.position.set(1.6, 2.6, 3.2);
    this._scene.add(key);
    // A dim fill from below-left, so the legs and the underside of the arms do
    // not fall into the same black as the panel background.
    const fill = new THREE.DirectionalLight(0x8899bb, 0.35);
    fill.position.set(-2, 0.4, 1.6);
    this._scene.add(fill);

    // Renderer construction is the one call here that can THROW — browsers cap
    // live WebGL contexts (Chrome allows sixteen), and this panel can be opened
    // alongside the identity preview, the inspector and the spawn library.
    //
    // Declared without an initialiser because the catch block ENDS IN A THROW,
    // which is what lets TypeScript prove both are assigned past the try: a
    // context that could not be created is reported, not absorbed, and `create`
    // turns it into a null the panel latches.
    let renderer: THREE.WebGLRenderer;
    let glCanvas: HTMLCanvasElement;
    try {
      glCanvas = document.createElement('canvas');
      glCanvas.width = RENDER_WIDTH;
      glCanvas.height = RENDER_HEIGHT;
      renderer = new THREE.WebGLRenderer({
        canvas: glCanvas,
        antialias: false,
        alpha: true,
        powerPreference: 'low-power',
      });
      renderer.setPixelRatio(1);
      renderer.setSize(RENDER_WIDTH, RENDER_HEIGHT, false);
      renderer.setClearColor(0x000000, 0);
    } catch (error) {
      console.warn(
        '[InventoryCharacterView] No WebGL context for the paper doll; the doll falls back to its backdrop.',
        error,
      );
      throw new WebGLContextUnavailable();
    }
    this._renderer = renderer;
    this._glCanvas = glCanvas;

    this.syncFromPlayer();

    // The world already announces an appearance change on the bus, and it is the
    // only channel that fires for a change made in the menu as well as in the
    // world. Polling the state store per frame instead would rebuild the avatar
    // on every re-render of the panel for nothing.
    this._unsubscribe = gameBus.on('PLAYER_APPEARANCE_CHANGED', () => this.syncFromPlayer());

    this._bindPointer();
  }

  /**
   * Builds the view, or returns null when there is no context left to build it
   * with.
   *
   * A FACTORY rather than a public constructor because "no WebGL" has to be a
   * value the caller can hold. A constructor that swallowed the failure would
   * leave the panel with a view that silently draws nothing, and one that threw
   * would take the whole inventory down with it — the panel's slots must keep
   * working on a machine with no spare context.
   */
  static create(): InventoryCharacterView | null {
    try {
      return new InventoryCharacterView();
    } catch (error) {
      if (error instanceof WebGLContextUnavailable) return null;
      throw error;
    }
  }

  /**
   * Re-reads the local player's appearance and rebuilds the avatar if it moved.
   *
   * Called on construction, on every appearance bus event, and by the panel's
   * render — the third caller is what covers the case where the appearance was
   * written straight to the state store by the menu, with no bus event.
   */
  syncFromPlayer(): void {
    const appearance = normalizeAvatarAppearance(readLocalAppearance() ?? {});
    this.setAppearance(appearance);
  }

  /** Swaps the avatar if the appearance actually changed. */
  setAppearance(appearance: AvatarAppearanceInput): void {
    const normalized: AvatarAppearance = normalizeAvatarAppearance(appearance);
    const signature = JSON.stringify(normalized);
    if (signature === this._appearanceSignature) return;
    this._appearanceSignature = signature;

    if (this._avatar !== null) {
      this._scene.remove(this._avatar);
      disposeAvatarGroup(this._avatar);
      this._avatar = null;
    }
    if (this._disposed) return;

    this._avatar = createAvatarGroup(normalized, { includeHitbox: false });
    this._avatar.rotation.y = this._yaw;
    this._scene.add(this._avatar);
    // The loadout rides on the avatar, so a rebuilt avatar loses it.
    this._applyLoadoutToAvatar();
    this.renderOnce();
  }

  /**
   * The item shown in the avatar's hand, or null for bare hands.
   *
   * One item, because the rig has one hand anchor (`AvatarBuilder.setAvatarEquippedItem`
   * parents the mesh to `rig.rightArm`). Passing the id of whatever is in the
   * `weapon` slot is what makes the doll agree with the loadout instead of
   * contradicting it.
   */
  setHeldItem(itemId: string | null | undefined): void {
    const next = typeof itemId === 'string' && itemId.length > 0 ? itemId : '';
    if (next === this._loadoutSignature) return;
    this._loadoutSignature = next;
    this._applyLoadoutToAvatar();
    this.renderOnce();
  }

  /**
   * Starts the idle loop. Idempotent.
   *
   * Gated on the panel being open rather than driven by `InventoryGridUI.update`,
   * because the panel can be open with the engine not in play mode — in which
   * case nothing calls `update` and a doll that depended on it would freeze
   * exactly when it is being looked at.
   */
  start(): void {
    if (this._disposed || this._running) return;
    this._running = true;
    if (this._rafId !== null) return;
    const tick = () => {
      if (this._disposed) return;
      this._rafId = window.requestAnimationFrame(tick);
      if (!this._running) return;
      this.renderOnce();
    };
    this._rafId = window.requestAnimationFrame(tick);
  }

  /** Stops the idle loop. Idempotent, and the loop parks rather than cancels. */
  stop(): void {
    this._running = false;
    this._dragging = false;
  }

  /** True while the idle loop is scheduled. The lifecycle assertion seam. */
  isRunning(): boolean {
    return this._running;
  }

  /**
   * One frame: advance the idle motion, render, blit.
   *
   * Driven from the rAF loop AND called directly whenever state changes, so the
   * doll is correct on the frame it is opened even if the loop has not started.
   */
  renderOnce(): void {
    if (this._disposed) return;
    const avatar = this._avatar;
    if (avatar !== null) {
      if (this._dragging) {
        // The pointer owns the yaw outright: the sway would fight the drag and
        // the figure would lag a frame behind the cursor.
        avatar.rotation.y = this._yaw;
      } else {
        const phase = (Date.now() % SWAY_PERIOD_MS) / SWAY_PERIOD_MS;
        // A full sine on yaw alone reads as a metronome; the body bob out of
        // phase with it is what makes the motion look like breathing.
        avatar.rotation.y = this._yaw + Math.sin(phase * Math.PI * 2) * SWAY_AMPLITUDE;
        avatar.position.y = Math.cos(phase * Math.PI * 2 * 2) * 0.012;
      }
    }

    this._renderer.render(this._scene, this._camera);
    this._context?.clearRect(0, 0, this._canvas.width, this._canvas.height);
    this._context?.drawImage(this._glCanvas, 0, 0, this._canvas.width, this._canvas.height);
  }

  /** Releases the renderer, the avatar, the bus subscription and the host. */
  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    this._running = false;
    if (this._rafId !== null) {
      window.cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    this._unsubscribe?.();
    if (this._avatar !== null) {
      this._scene.remove(this._avatar);
      disposeAvatarGroup(this._avatar);
      this._avatar = null;
    }
    this._renderer?.dispose();
    this.element.remove();
  }

  // ── Internals ────────────────────────────────────────────────────────────

  /**
   * Drag to turn.
   *
   * Bound on the HOST and not on the panel, so a press that lands on an equip
   * slot — which sits on top of the doll — is not swallowed. It uses pointer
   * events and does not `preventDefault` the default, because the panel's own
   * item drag is a `mousedown` handler on `.inv-item` and must keep working when
   * the press starts on an item.
   */
  private _bindPointer(): void {
    this.element.addEventListener('pointerdown', (e) => {
      if (this._disposed || this._avatar === null) return;
      this._dragging = true;
      this._lastPointerX = e.clientX;
      this.element.setPointerCapture?.(e.pointerId);
    });
    this.element.addEventListener('pointermove', (e) => {
      if (!this._dragging || this._avatar === null) return;
      this._yaw += (e.clientX - this._lastPointerX) * DRAG_RADIANS_PER_PIXEL;
      this._lastPointerX = e.clientX;
      this._avatar.rotation.y = this._yaw;
      this.renderOnce();
    });
    const release = () => { this._dragging = false; };
    this.element.addEventListener('pointerup', release);
    this.element.addEventListener('pointercancel', release);
    // A press that ends outside the host would otherwise leave the doll locked at
    // whatever yaw the pointer left it at, with no way to turn it back.
    this.element.addEventListener('lostpointercapture', release);
  }

  /** Pushes the held item onto the current avatar, if there is one. */
  private _applyLoadoutToAvatar(): void {
    if (this._avatar === null) return;
    setAvatarEquippedItem(this._avatar, this._loadoutSignature);
  }
}