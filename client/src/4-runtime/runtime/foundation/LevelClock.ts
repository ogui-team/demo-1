/**
 * THE LEVEL CLOCK — seconds of LEVEL time, and nothing else.
 *
 * Three clocks exist in this engine, and they answer three different
 * questions. Conflating them is how timers jump after a tab switch:
 *
 *   WallClock        `performance.now()` — real time. FPS counters and UI
 *                    smoothing ONLY. Never gameplay.
 *   FixedSimClock    the GameLoop's fixed-step simulation time
 *                    (`getSimulationTime()`). Deterministic, frame-rate
 *                    independent, monotonic across mode switches.
 *   LevelClock       THIS clock: seconds elapsed INSIDE the current level,
 *                    for level-scoped timers (dungeon pressure, wave
 *                    schedules, level HUD readouts).
 *
 * The rules that make it a level clock rather than a third wall clock:
 *
 *   - It starts at 0 and stays at 0 through boot, login, menus and asset /
 *     world loading. `start()` fires only when a level is actually MOUNTED
 *     (the `WORLD_READY` moment in the boot chain).
 *   - `pause()` fires on disconnect; the editor-mode pause is owned by the
 *     editor/play isolation path (S3-T3). Pausing RETAINS elapsed time.
 *   - `reset()` fires only on explicit level/dungeon enter or restart.
 *   - `tick(dt)` accepts only clamped frame deltas: the input is clamped
 *     to [0, MAX_FRAME_DELTA_SECONDS] here regardless of the caller, so a
 *     tab-switch burst or a debugger pause can never inject hidden time.
 *     (The GameLoop's visibility rebase already prevents the burst; this
 *     clamp is the second wall, because a clock that trusts its callers
 *     will eventually be handed one it shouldn't.)
 *
 * Tick source: the GameLoop's frame channel via `installLevelClock()`,
 * called from `startEngineLoop`. The frame channel is scaled by the
 * engine time scale, so a paused simulation (scale 0) does not advance
 * level time — correct for level timers.
 */

import { gameBus } from '@engine/1-kernel/core/public-api';
import { MAX_FRAME_DELTA_SECONDS, onUpdate } from '@engine/4-runtime/runtime/foundation/GameLoop';

export class LevelClock {
  private elapsedSeconds = 0;
  private running = false;

  /** Zero the clock and stop it. Fires only on level/dungeon enter or restart. */
  reset(): void {
    this.elapsedSeconds = 0;
    this.running = false;
  }

  /** Begin (or continue) advancing. Idempotent. Fires when a level mounts. */
  start(): void {
    this.running = true;
  }

  /** Freeze, retaining elapsed time. Fires on disconnect. */
  pause(): void {
    this.running = false;
  }

  /** Continue from the retained elapsed time. */
  resume(): void {
    this.running = true;
  }

  /**
   * Advance by one frame's delta. The delta is clamped to
   * [0, MAX_FRAME_DELTA_SECONDS] before it is accepted — non-finite and
   * negative inputs advance nothing.
   */
  tick(deltaSeconds: number): void {
    if (!this.running) return;
    if (!Number.isFinite(deltaSeconds) || deltaSeconds <= 0) return;
    this.elapsedSeconds += Math.min(deltaSeconds, MAX_FRAME_DELTA_SECONDS);
  }

  getElapsedSeconds(): number {
    return this.elapsedSeconds;
  }

  isRunning(): boolean {
    return this.running;
  }
}

/** The one level clock. A second instance would be a second answer to "how long has this level been running". */
export const levelClock = new LevelClock();

let installed = false;
let uninstallTick: (() => void) | null = null;
let uninstallLifecycle: (() => void) | null = null;

/**
 * Wire the level clock to the loop and the network lifecycle. Idempotent —
 * calling it on every `startEngineLoop` is safe; the subscriptions are
 * installed once. Disconnects pause the clock (elapsed retained); a
 * reconnect does NOT auto-resume it — resuming is the level-mount path's
 * decision (`start()`), because a reconnected socket is not a ready world.
 */
export function installLevelClock(): void {
  if (installed) return;
  installed = true;
  uninstallTick = onUpdate((deltaTime) => {
    levelClock.tick(deltaTime);
  });
  uninstallLifecycle = gameBus.on('networkLifecycle', (payload: { state?: string }) => {
    if (payload?.state === 'disconnected' || payload?.state === 'connection_closed') {
      levelClock.pause();
    }
  });
}

/** Undo `installLevelClock`. For engine teardown / tests. */
export function uninstallLevelClock(): void {
  uninstallTick?.();
  uninstallTick = null;
  uninstallLifecycle?.();
  uninstallLifecycle = null;
  installed = false;
}
