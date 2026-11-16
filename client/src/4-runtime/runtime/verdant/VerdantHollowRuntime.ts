// File: client/src/4-runtime/runtime/verdant/VerdantHollowRuntime.ts
//
// THE 4-RUNTIME SIDE OF THE VERDANT HOLLOW
// ---------------------------------------
// `VerdantHollowSystem` (2-systems) needs a camera, a scene, frame stats, GPU
// counters, environment writes and the camera/input/simulation seams. None of
// that is reachable from 2-systems without importing 4-runtime, which inverts
// the layering. So this file fulfils `FlythroughHost` from the engine facade and
// drives the system from the engine's own render loop.
//
// WHY THE RENDER PHASE
// --------------------
// The demo freezes gameplay by setting the engine time scale to zero. `GameLoop`
// gates update callbacks behind a non-zero delta, so an update-phase callback
// would never run again after the first frame. Render callbacks have no such
// gate; the delta is taken from the wall clock here, exactly as the fly-through
// runtime does. The camera therefore lands one frame behind, which is
// indistinguishable from a slightly longer exposure and a far better trade than
// a demo that does not run at all.
//
// THE HOST IS SHARED WITH THE FLY-THROUGH, NOT DUPLICATED
// ------------------------------------------------------
// `EngineFlythroughHost` is not fly-through-specific: it is the engine's
// implementation of a capability list (camera, scene, counters, GPU timer,
// render origin, environment, camera authority, input context, simulation
// freeze). A second host class would be a second implementation of the same
// save/restore contract, and the second one is where the drift starts.

import { VerdantHollowSystem } from '@engine/2-systems/render/cinematic/verdant/VerdantHollowSystem';
import type { AvatarAppearanceInput } from '@engine/2-systems/gameplay/game/AvatarBuilder';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { onRender } from '@engine/4-runtime/runtime/foundation/GameLoop';
import { EngineFlythroughHost } from '@engine/4-runtime/runtime/flythrough/FlythroughCameraRuntime';

let activeSystem: VerdantHollowSystem | null = null;
let activeUnsubscribe: (() => void) | null = null;

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/**
 * Create (or return) the process-wide hollow system, wired to the render loop.
 *
 * Idempotent: the main menu constructs one at boot so the F10 hotkey exists
 * before anything is pressed, and a second menu gets the same instance instead
 * of a second camera owner fighting the first for the frame.
 */
export function createVerdantHollowSystem(): VerdantHollowSystem {
  if (activeSystem !== null) return activeSystem;

  const stateManager = Engine.getStateManagerInstance();
  const stored = stateManager?.get('lobby.localPlayer.appearance')
    ?? stateManager?.get('player.local.appearance')
    ?? {};
  const appearance = stored as AvatarAppearanceInput;
  const system = new VerdantHollowSystem(new EngineFlythroughHost(), { appearance });
  activeSystem = system;

  let lastTickAt = nowMs();
  activeUnsubscribe = onRender(() => {
    const current = nowMs();
    const delta = (current - lastTickAt) / 1000;
    lastTickAt = current;
    system.update(delta);
  });

  return system;
}

export function getVerdantHollowSystem(): VerdantHollowSystem | null {
  return activeSystem;
}

/** Tear the system down and unhook the render tick. Idempotent. */
export function disposeVerdantHollowSystem(): void {
  if (activeUnsubscribe !== null) {
    activeUnsubscribe();
    activeUnsubscribe = null;
  }
  activeSystem?.dispose();
  activeSystem = null;
}