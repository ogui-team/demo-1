// File: client/src/1-kernel/input/GamepadPoller.ts
// E1 — standard-mapping gamepad polling over the existing input layer.
//
// `InputMappingCore` already speaks gamepad bindings (`InputDevice =
// 'gamepad'`, `gamepadButton`), but nothing ever translated a real
// `navigator.getGamepads()` snapshot into its `RawInputEvent`s: the mapping
// engine existed and no device fed it. This poller is that translator.
//
// Pure and injectable by design: the snapshot source is a parameter
// (defaulting to the browser), so the mapping, deadzone and edge detection
// are unit-testable without hardware. Layer rule: 1-kernel, imports only
// the sibling input types.

import type { InputAction, InputAxis, RawInputEvent } from './InputMappingCore';

/** Actions a gamepad can name: the core set plus mount and ping (E1 spec). */
export type GamepadAction = InputAction | 'mount' | 'ping';

export interface GamepadButtonLike {
  readonly pressed: boolean;
  readonly value: number;
}

export interface GamepadSnapshotLike {
  readonly buttons: ReadonlyArray<GamepadButtonLike>;
  readonly axes: ReadonlyArray<number>;
}

export type GamepadSnapshotSource = () => ReadonlyArray<GamepadSnapshotLike | null> | null;

/**
 * W3C "standard" mapping, button index → action:
 *   0 south (A/Cross)   interact        7 right trigger  attack_primary
 *   1 east  (B/Circle)  mount           8 back/select    inventory
 *   2 west  (X/Square)  skill_4         9 start          ping
 *   3 north (Y/Triangle)skill_3        10 left stick    dash
 *   4 left bumper       skill_1        11 right stick   ultimate
 *   5 right bumper      skill_2
 *   6 left trigger      attack_secondary
 * Axes follow the standard layout: 0/1 left stick (move), 2/3 right stick (look).
 */
export const STANDARD_GAMEPAD_BUTTON_ACTIONS: Readonly<Record<number, GamepadAction>> = {
  0: 'interact',
  1: 'mount',
  2: 'skill_4',
  3: 'skill_3',
  4: 'skill_1',
  5: 'skill_2',
  6: 'attack_secondary',
  7: 'attack_primary',
  8: 'inventory',
  9: 'ping',
  10: 'dash',
  11: 'ultimate',
};

export const STANDARD_GAMEPAD_AXIS_MAP: ReadonlyArray<InputAxis> = ['move_x', 'move_y', 'look_x', 'look_y'];

export const GAMEPAD_DEFAULT_DEADZONE = 0.15;

/** Clamp to [-1, 1], zero inside the deadzone, rescale the remainder to full range. */
export function applyAxisDeadzone(value: number, deadzone = GAMEPAD_DEFAULT_DEADZONE): number {
  if (!Number.isFinite(value)) return 0;
  const clamped = Math.min(1, Math.max(-1, value));
  const magnitude = Math.abs(clamped);
  if (magnitude < deadzone) return 0;
  const rescaled = (magnitude - deadzone) / (1 - deadzone);
  return clamped < 0 ? -rescaled : rescaled;
}

export interface GamepadPollResult {
  /** Edge events only (press/release transitions) this poll. */
  readonly events: ReadonlyArray<RawInputEvent>;
  /** Currently connected snapshot, or null when no pad is present. */
  readonly snapshot: GamepadSnapshotLike | null;
}

export interface GamepadPollerOptions {
  readonly deadzone?: number;
  readonly getGamepads?: GamepadSnapshotSource;
}

function browserGamepadSource(): ReadonlyArray<GamepadSnapshotLike | null> | null {
  if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return null;
  return navigator.getGamepads();
}

/**
 * Polls one gamepad and translates it into `RawInputEvent`s for
 * `InputMappingCore`. `mount`/`ping` joined the `InputAction` union with
 * this poller (E1), so they travel the same path as every other action.
 *
 * Lifecycle: `pollOnce` is driven by the owner's tick (no timer of its own,
 * no allocation beyond the event objects a transition actually produces).
 * `start`/`stop` exist for owners without a tick and are `AbortController`-
 * cancellable plus `dispose()`-clean.
 */
export class GamepadPoller {
  private readonly deadzone: number;
  private readonly source: GamepadSnapshotSource;
  private readonly previousButtons: boolean[] = [];
  private rafId: number | null = null;
  private abortCleanup: (() => void) | null = null;

  constructor(options: GamepadPollerOptions = {}) {
    this.deadzone = options.deadzone ?? GAMEPAD_DEFAULT_DEADZONE;
    this.source = options.getGamepads ?? browserGamepadSource;
  }

  /** Poll once. Returns edge events for `InputMappingCore.processEvent`. */
  pollOnce(timestampMs: number): GamepadPollResult {
    const snapshot = this.firstConnectedSnapshot();
    if (!snapshot) {
      this.previousButtons.length = 0;
      return { events: [], snapshot: null };
    }

    const events: RawInputEvent[] = [];
    const buttonCount = Math.max(snapshot.buttons.length, this.previousButtons.length);
    for (let index = 0; index < buttonCount; index += 1) {
      const pressed = snapshot.buttons[index]?.pressed ?? false;
      const wasPressed = this.previousButtons[index] ?? false;
      this.previousButtons[index] = pressed;
      if (pressed === wasPressed) continue;
      const action = STANDARD_GAMEPAD_BUTTON_ACTIONS[index];
      if (!action) continue;
      events.push({
        device: 'gamepad',
        timestampMs,
        action,
        pressed,
      });
    }

    for (let axisIndex = 0; axisIndex < STANDARD_GAMEPAD_AXIS_MAP.length; axisIndex += 1) {
      const raw = snapshot.axes[axisIndex] ?? 0;
      events.push({
        device: 'gamepad',
        timestampMs,
        axis: STANDARD_GAMEPAD_AXIS_MAP[axisIndex],
        value: applyAxisDeadzone(raw, this.deadzone),
      });
    }

    return { events, snapshot };
  }

  /** True when a gamepad is currently reporting. */
  isConnected(): boolean {
    return this.firstConnectedSnapshot() !== null;
  }

  /**
   * Drive polling from rAF until stopped. `signal` abort or `stop()` ends
   * the loop and cancels the pending frame — the cleanup the input layer's
   * other listeners already honour via AbortController.
   */
  start(onEvents: (events: ReadonlyArray<RawInputEvent>) => void, signal?: AbortSignal): void {
    this.stop();
    if (typeof requestAnimationFrame !== 'function') return;
    const tick = (timestampMs: number): void => {
      if (signal?.aborted) return;
      const { events } = this.pollOnce(timestampMs);
      if (events.length > 0) onEvents(events);
      this.rafId = requestAnimationFrame(tick);
    };
    if (signal) {
      const onAbort = (): void => this.stop();
      signal.addEventListener('abort', onAbort, { once: true });
      this.abortCleanup = (): void => signal.removeEventListener('abort', onAbort);
    }
    this.rafId = requestAnimationFrame(tick);
  }

  stop(): void {
    if (this.rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.rafId);
    }
    this.rafId = null;
    this.abortCleanup?.();
    this.abortCleanup = null;
  }

  dispose(): void {
    this.stop();
    this.previousButtons.length = 0;
  }

  private firstConnectedSnapshot(): GamepadSnapshotLike | null {
    const snapshots = this.source();
    if (!snapshots) return null;
    for (const snapshot of snapshots) {
      if (snapshot) return snapshot;
    }
    return null;
  }
}
