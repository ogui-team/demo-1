/**
 * THE EXECUTOR — the synchronous 60 Hz kernel.
 *
 * The world never stops. The Director thinks in seconds; the Executor acts in
 * ticks. It burns the current IntentHorizon by streaming synthetic input to the
 * engine's InputRouter on every engine tick, while sampling high-resolution
 * telemetry into a ring buffer. If the Director stalls, the runner switches to
 * an idle/stabilize horizon so the body keeps standing and logging drift rather
 * than freezing mid-stride.
 *
 * ETHOS: the Executor is the ONLY writer of intent. It never reads the scene
 * graph and never writes authoritative state — it dispatches the same synthetic
 * events a player's keyboard would, through the same InputRouter the player's
 * keyboard uses. That is the whole point: the engine cannot tell the agent's
 * body from a human's.
 */

import type {
  ActionBit,
  HorizonStatus,
  IntentHorizon,
  Subroutine,
  TelemetrySample,
  Vec3,
  WorldSnapshot,
} from './types';
import { distance } from './math';

export type { HorizonStatus };

/** The seam to the engine's input path. The default dispatches DOM events. */
export interface SyntheticInputSink {
  keyDown(code: string, key: string): void;
  keyUp(code: string, key: string): void;
  look(deltaXpx: number, deltaYpx: number): void;
  primary(pressed: boolean): void;
}

const ACTION_TO_KEY: Record<Exclude<ActionBit, 'primaryFire'>, { code: string; key: string }> = {
  forward: { code: 'KeyW', key: 'w' },
  back: { code: 'KeyS', key: 's' },
  left: { code: 'KeyA', key: 'a' },
  right: { code: 'KeyD', key: 'd' },
  jump: { code: 'Space', key: ' ' },
  crouch: { code: 'ControlLeft', key: 'Control' },
  interact: { code: 'KeyE', key: 'e' },
  grab: { code: 'KeyG', key: 'g' },
  throw: { code: 'KeyT', key: 't' },
};

/** Pixels of mouse movement per radian of look. A tuning knob, not a constant. */
const LOOK_PIXELS_PER_RADIAN = 900;

/**
 * Default sink: dispatch the same events a physical keyboard/mouse would. The
 * router listens at the document/window level, so events dispatched on `document`
 * reach `PlayController.handleKeyDown` and the routed chain exactly as a real
 * keypress does (the same path `touchActionBar` already uses).
 */
export class DomSyntheticInputSink implements SyntheticInputSink {
  keyDown(code: string, key: string): void {
    dispatchKey('keydown', code, key);
  }
  keyUp(code: string, key: string): void {
    dispatchKey('keyup', code, key);
  }
  look(deltaXpx: number, deltaYpx: number): void {
    if (typeof document === 'undefined') return;
    document.dispatchEvent(
      new MouseEvent('mousemove', {
        movementX: deltaXpx,
        movementY: deltaYpx,
        bubbles: true,
      }),
    );
  }
  primary(pressed: boolean): void {
    if (typeof document === 'undefined') return;
    document.dispatchEvent(
      new MouseEvent(pressed ? 'mousedown' : 'mouseup', { button: 0, bubbles: true }),
    );
  }
}

function dispatchKey(type: 'keydown' | 'keyup', code: string, key: string): void {
  if (typeof document === 'undefined') return;
  // Dispatch on document only. bubbles:true propagates to window-level
  // listeners (the InputRouter global handlers) exactly once; dispatching on
  // window as well made those listeners see every key twice.
  document.dispatchEvent(
    new KeyboardEvent(type, { code, key, bubbles: true, cancelable: true }),
  );
}

export interface ExecutorDeps {
  sink: SyntheticInputSink;
  readSnapshot: () => WorldSnapshot;
  /** Ring capacity in samples. 600 ≈ 60 s at 10 Hz. */
  telemetryCapacity?: number;
}

export class IntentExecutor {
  private readonly sink: SyntheticInputSink;
  private readonly readSnapshot: () => WorldSnapshot;
  private readonly capacity: number;

  private horizon: IntentHorizon | null = null;
  private subroutineIndex = 0;
  private subroutineElapsedMs = 0;
  private horizonElapsedMs = 0;
  /** Index of the subroutine whose look impulse has already been consumed. */
  private lookAppliedIndex = -1;

  private readonly pressed = new Set<ActionBit>();
  private readonly ring: TelemetrySample[] = [];
  private telemetryAccumMs = 0;

  constructor(deps: ExecutorDeps) {
    this.sink = deps.sink;
    this.readSnapshot = deps.readSnapshot;
    this.capacity = Math.max(1, deps.telemetryCapacity ?? 600);
  }

  setHorizon(horizon: IntentHorizon): void {
    this.releaseAll();
    this.horizon = horizon;
    this.subroutineIndex = 0;
    this.subroutineElapsedMs = 0;
    this.horizonElapsedMs = 0;
    this.lookAppliedIndex = -1;
  }

  clear(): void {
    this.releaseAll();
    this.horizon = null;
  }

  getTelemetry(): readonly TelemetrySample[] {
    return this.ring;
  }

  /** Advance one engine tick. Returns the horizon's status after this tick. */
  tick(dtMs: number): HorizonStatus {
    this.sampleTelemetry(dtMs);

    const horizon = this.horizon;
    if (horizon === null) return 'idle';

    this.horizonElapsedMs += dtMs;
    this.subroutineElapsedMs += dtMs;

    if (this.subroutineIndex >= horizon.subroutines.length) {
      return this.finish();
    }

    const sub = horizon.subroutines[this.subroutineIndex];
    if (sub === undefined) return this.finish();

    this.applyInput(sub);

    if (this.isTerminated(sub)) {
      this.releaseAll();
      this.subroutineIndex += 1;
      this.subroutineElapsedMs = 0;
      if (this.subroutineIndex >= horizon.subroutines.length) {
        return this.finish();
      }
      return 'running';
    }

    if (this.horizonElapsedMs >= horizon.durationMs) {
      return this.finish();
    }
    return 'running';
  }

  private finish(): HorizonStatus {
    this.releaseAll();
    this.horizon = null;
    return 'completed';
  }

  private applyInput(sub: Subroutine): void {
    const input = sub.input;

    // Look is an impulse, consumed once on the first tick of a subroutine —
    // not a rate integrated across the whole horizon (which spun the body).
    if (input.look && this.lookAppliedIndex !== this.subroutineIndex) {
      this.sink.look(
        input.look.yaw * LOOK_PIXELS_PER_RADIAN,
        input.look.pitch * LOOK_PIXELS_PER_RADIAN,
      );
      this.lookAppliedIndex = this.subroutineIndex;
    }

    const desired = new Set<ActionBit>(input.buttons ?? []);
    if (input.move) {
      if (input.move.z > 0.01) desired.add('forward');
      if (input.move.z < -0.01) desired.add('back');
      if (input.move.x < -0.01) desired.add('left');
      if (input.move.x > 0.01) desired.add('right');
    }

    // Release buttons no longer held.
    for (const bit of this.pressed) {
      if (!desired.has(bit)) this.releaseBit(bit);
    }
    // Press newly held buttons.
    for (const bit of desired) {
      if (!this.pressed.has(bit)) this.pressBit(bit);
    }
  }

  private pressBit(bit: ActionBit): void {
    this.pressed.add(bit);
    if (bit === 'primaryFire') {
      this.sink.primary(true);
      return;
    }
    const mapping = ACTION_TO_KEY[bit];
    this.sink.keyDown(mapping.code, mapping.key);
  }

  private releaseBit(bit: ActionBit): void {
    this.pressed.delete(bit);
    if (bit === 'primaryFire') {
      this.sink.primary(false);
      return;
    }
    const mapping = ACTION_TO_KEY[bit];
    this.sink.keyUp(mapping.code, mapping.key);
  }

  private releaseAll(): void {
    for (const bit of [...this.pressed]) this.releaseBit(bit);
  }

  private isTerminated(sub: Subroutine): boolean {
    const until = sub.until;
    if (until.kind === 'timeout') {
      return this.subroutineElapsedMs >= sub.input.durationMs;
    }
    if (until.kind === 'distanceTo') {
      const p = this.readSnapshot().player.position;
      if (distance(p, until.target) <= until.radius) return true;
      return this.subroutineElapsedMs >= sub.input.durationMs;
    }
    // Named predicates are resolved by the host; the Executor treats them as
    // timeout-bounded so a missing predicate can never wedge the body forever.
    return this.subroutineElapsedMs >= sub.input.durationMs;
  }

  private sampleTelemetry(dtMs: number): void {
    this.telemetryAccumMs += dtMs;
    if (this.telemetryAccumMs < 100) return; // 10 Hz
    this.telemetryAccumMs = 0;
    const snap = this.readSnapshot();
    this.ring.push({
      tick: snap.tick,
      t: snap.timeSeconds,
      position: { ...snap.player.position },
      velocity: { ...snap.player.velocity },
      correctionDistance: snap.metrics.correctionDistance,
      frameMs: snap.metrics.frameMs,
    });
    while (this.ring.length > this.capacity) this.ring.shift();
  }
}

/**
 * The Director-stall fallback: stand ground, release everything, and let the
 * telemetry ring accumulate drift. A cognitive-latency incident must never
 * become a frozen body — a frozen body is an input-drop false positive.
 */
export function stabilizeHorizon(durationMs = 2000): IntentHorizon {
  return {
    objective: 'stabilize: stand ground and monitor drift after a cognitive-latency incident',
    durationMs,
    subroutines: [
      {
        input: { durationMs },
        until: { kind: 'timeout' },
      },
    ],
  };
}