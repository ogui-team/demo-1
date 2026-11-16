// File: client/src/4-runtime/runtime/camera/FrontEndCameraStage.ts
//
// WHO OWNS THE FRONT-END CAMERA
// =============================
// Before a match exists, three things want the one perspective camera: the main menu,
// the login vista, and the camera fly-through. Two of them also want `scene.fog`, and
// two of them want `scene.background`. This module is the single authority for which of
// them is writing.
//
// 'verdant' IS A SECOND DEMO, NOT A SECOND CAMERA
// ----------------------------------------------
// The forest benchmark needs the same exclusive ownership as the fly-through, and a
// boolean "is the fly-through running" would have made the two demos fight over the
// same flag. A mode per demo is the same reasoning as a mode per screen: exactly one
// writer exists at a time, and moving between them is one assignment instead of a
// negotiation. The engine's F9/F10 hotkeys both consult this stage before starting, so
// neither demo can be launched on top of the other.
//
// WHY A MODE AND NOT A FLAG PER WRITER
// ------------------------------------
// The arrangement this replaces was one exported boolean per writer —
// `isLoginVistaDriving()`, `isFlythroughCameraActive()` — and every writer tested every
// other writer before it moved anything. That shape cannot express the request the
// screens actually make ("the main menu is a static forward camera; the other menus want
// a pillar"), because a boolean can only answer "is somebody else already holding it".
// Three flags over one camera is also three save/restore stacks racing over the same two
// scene globals, and the winner was whichever guard happened to run last.
//
// A MODE answers the question the screen is asking. Exactly one owner exists at a time,
// so no writer has to check another writer, and moving between screens is one assignment
// instead of a negotiation.
//
// 'vista' AND NOT 'login'
// -----------------------
// It was `login`, back when the sign-in screen was the only menu that wanted the
// monolith. Then host-match wanted it too, and two modes that mean one picture is worse
// than one mode that is named for the picture: every switch over this union would have
// grown a branch where the two had to agree, and there would have been no single answer
// to "is the vista up".
//
// 'game' IS A REAL VALUE, NOT A NULL
// -----------------------------------
// It means "the player owns the camera now". Modelling it as `null` invites
// `if (owner === null) takeIt()`, which is precisely how a menu silently grabs the
// camera back during a live match. Taking the camera from a live session has to be a
// deliberate act.
//
// 'flythrough' LIVES HERE EVEN THOUGH THE DEMO IS A LOWER-LAYER SYSTEM
// -------------------------------------------------------------------
// `FlythroughCameraSystem` is under `2-systems/` and must not import a `4-runtime`
// module. So the demo does not claim the stage itself: its start hook, which the main
// menu registers in `4-runtime`, does. The hook fires at the very top of `start()`,
// before the system snapshots the camera, so by the time it captures anything the menu
// and the vista have already released and put back what they took.

import { gameBus } from '@engine/1-kernel/core/public-api';

export type FrontEndCameraMode = 'menu' | 'vista' | 'flythrough' | 'verdant' | 'game';

/** The modes in which something outside the game loop is writing the camera. */
export type FrontEndCameraOwner = Exclude<FrontEndCameraMode, 'game'>;

type ModeListener = (mode: FrontEndCameraMode, previous: FrontEndCameraMode) => void;

let mode: FrontEndCameraMode = 'game';
const listeners = new Set<ModeListener>();
let releaseLifecycleHandover: (() => void) | null = null;

/**
 * The mode as it stands. `'game'` until somebody claims the camera, which is the right
 * default: an unclaimed camera belongs to whoever is playing, and nothing in the front
 * end writes it until a menu screen deliberately asks.
 */
export function getFrontEndCameraMode(): FrontEndCameraMode {
  return mode;
}

/**
 * Hand the camera to a new owner. The single entry point for every transition.
 *
 * Order matters and is the caller's to get right: listeners run FIRST, so an owner that
 * is losing the camera releases it and restores whatever it took — and the incoming
 * owner applies its own pose after this call returns. That is why `MainMenu` sets the
 * mode and *then* writes its camera rather than doing both inside a listener: the vista
 * is constructed during bootstrap before the menu exists, so listener registration
 * order happens to be the wrong way round, and relying on it would be a trap.
 */
export function setFrontEndCameraMode(next: FrontEndCameraMode): void {
  installLifecycleHandover();
  if (next === mode) return;
  const previous = mode;
  mode = next;
  // Copied before iterating. A listener is allowed to unsubscribe itself, and mutating
  // a Set while `for...of` walks it skips the entry after the removed one.
  for (const listener of [...listeners]) {
    try {
      listener(next, previous);
    } catch (error) {
      // One broken listener must not strand the handover. The mode has already changed,
      // so letting this propagate would leave the stage claiming a camera that nobody
      // applied, and would skip every listener after it — including the one whose teardown
      // is the only reason the mode can move at all. Swallowed and logged, because the
      // camera is already handed over either way and a console line is the right size of
      // complaint for it.
      console.error('[FrontEndCameraStage] a camera-mode listener threw; handover continued', error);
    }
  }
}

/** Is this particular writer the one holding the camera? Replaces every guard. */
export function ownsFrontEndCamera(owner: FrontEndCameraOwner): boolean {
  return mode === owner;
}

/**
 * React to ownership changes. Returns an unsubscribe function.
 *
 * Listeners are for REACTING, not for taking. A listener that writes the camera in
 * response to a mode change races whichever owner is being released; see
 * `setFrontEndCameraMode`.
 */
export function onFrontEndCameraModeChanged(listener: ModeListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * `PLAY_ACTIVE` is the one lifecycle transition that means "the world is being built and
 * the camera belongs to the player again", and it is used for exactly this kind of
 * handover elsewhere in the boot. The login vista used to subscribe to it privately;
 * the subscription lives here now so there is ONE thing driving front-end ownership
 * rather than one per writer, each with its own idea of when to stand down.
 *
 * Installed on the first mode change rather than at module load: importing this module
 * must not have a side effect, because the editor and the test suite import it without
 * ever booting a game.
 */
function installLifecycleHandover(): void {
  if (releaseLifecycleHandover !== null) return;
  releaseLifecycleHandover = gameBus.on('LIFECYCLE_CHANGED', ({ to }) => {
    if (to === 'PLAY_ACTIVE') setFrontEndCameraMode('game');
  });
}