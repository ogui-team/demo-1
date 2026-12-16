// File: client/src/1-kernel/input/InputMappingCore.ts
// Phase 3 & 4 — Action Input Mapping System.
//
// Rebindable Action/Axis mapping engine (Keyboard, Mouse, Gamepad abstraction),
// combo sequence detector (double-tap dash, action chaining), and CombatInputBuffer
// integration for smooth ARPG combat.
//
// Pure data; no DOM, no UI, no rendering. All input events are supplied by the
// caller (input layer translates raw events into these structures), keeping this
// module deterministic and replay-friendly.
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import { CombatInputBuffer } from '../gameplay/CombatInputBuffer';
import { GameplayTagSystem, type TagMask } from '../gameplay/GameplayTagSystem';

export type InputDevice = 'keyboard' | 'mouse' | 'gamepad';

export type InputAction =
  | 'move_up'
  | 'move_down'
  | 'move_left'
  | 'move_right'
  | 'dash'
  | 'attack_primary'
  | 'attack_secondary'
  | 'skill_1'
  | 'skill_2'
  | 'skill_3'
  | 'skill_4'
  | 'ultimate'
  | 'interact'
  | 'inventory'
  | 'character'
  | 'map'
  | 'mount'
  | 'ping';

export type InputAxis = 'move_x' | 'move_y' | 'look_x' | 'look_y';

export interface InputBinding {
  readonly action: InputAction;
  readonly device: InputDevice;
  /** Keyboard key code (e.g. 'KeyW', 'Space'). */
  readonly key?: string;
  /** Mouse button code (e.g. 'Mouse0', 'Mouse1'). */
  readonly mouseButton?: number;
  /** Gamepad button code (e.g. 'Button0', 'Button1'). */
  readonly gamepadButton?: number;
  /** Axis for analog input. */
  readonly axis?: InputAxis;
  /** Axis deadzone 0..1. Default 0.15. */
  readonly deadzone?: number;
}

export interface RawInputEvent {
  readonly device: InputDevice;
  readonly timestampMs: number;
  /** Action pressed/released. */
  readonly action?: InputAction;
  readonly pressed?: boolean;
  /** Axis value -1..1. */
  readonly axis?: InputAxis;
  readonly value?: number;
}

export interface ComboStep {
  readonly action: InputAction;
  /** Max ms between this step and the previous. Default 500. */
  readonly windowMs?: number;
}

export interface ComboDef {
  readonly id: string;
  readonly name: string;
  readonly steps: ReadonlyArray<ComboStep>;
  /** Action triggered when the combo completes. */
  readonly triggerAction: InputAction;
}

export interface ComboMatch {
  readonly comboId: string;
  readonly completedAt: number;
}

export interface MappingOptions {
  /** CombatInputBuffer to feed accepted actions into. */
  readonly combatBuffer?: CombatInputBuffer;
  /** Tag system for action-to-tag bindings. */
  readonly tagSystem?: GameplayTagSystem;
}

export interface ActionState {
  readonly action: InputAction;
  readonly pressed: boolean;
  readonly justPressed: boolean;
  readonly justReleased: boolean;
  readonly holdMs: number;
}

export interface AxisState {
  readonly axis: InputAxis;
  readonly value: number;
}

export class InputMappingCore {
  private readonly combatBuffer: CombatInputBuffer | null;
  private readonly tagSystem: GameplayTagSystem | null;
  private readonly bindings = new Map<string, InputBinding>(); // key = device|action|code
  private readonly actionToTag = new Map<InputAction, TagMask>();
  private readonly comboDefs = new Map<string, ComboDef>();

  // Current frame state.
  private readonly pressedActions = new Set<InputAction>();
  private readonly actionPressedAt = new Map<InputAction, number>();
  private readonly actionReleasedAt = new Map<InputAction, number>();
  private readonly axisValues = new Map<InputAxis, number>();

  // Combo tracking.
  private comboHistory: Array<{ action: InputAction; at: number }> = [];
  private activeCombo: { comboId: string; stepIndex: number; lastAt: number } | null = null;

  constructor(options: MappingOptions = {}) {
    this.combatBuffer = options.combatBuffer ?? null;
    this.tagSystem = options.tagSystem ?? null;
  }

  /** Subscribe/compose: exposed for external event bus wiring. */
  get buffer(): CombatInputBuffer | null {
    return this.combatBuffer;
  }

  /** Bind an input to an action. Returns the binding key. */
  bind(action: InputAction, binding: InputBinding): string {
    const key = `${binding.device}|${action}|${binding.key ?? binding.mouseButton ?? binding.gamepadButton ?? binding.axis ?? ''}`;
    this.bindings.set(key, binding);
    return key;
  }

  /** Unbind a binding by key. */
  unbind(key: string): boolean {
    return this.bindings.delete(key);
  }

  /** Clear all bindings. */
  clearBindings(): void {
    this.bindings.clear();
  }

  /** Bind an action to a GameplayTag mask (for ability/skill tag gating). */
  bindActionToTag(action: InputAction, tagMask: TagMask): void {
    this.actionToTag.set(action, tagMask);
  }

  /** Get the tag mask for an action. */
  getActionTag(action: InputAction): TagMask | undefined {
    return this.actionToTag.get(action);
  }

  /** Register a combo definition. */
  registerCombo(combo: ComboDef): void {
    this.comboDefs.set(combo.id, combo);
  }

  /** Process a raw input event. Returns any triggered action or combo. */
  processEvent(event: RawInputEvent): {
    readonly action?: InputAction;
    readonly pressed?: boolean;
    readonly combo?: ComboMatch;
  } {
    const result: { action?: InputAction; pressed?: boolean; combo?: ComboMatch } = {};

    // Resolve action from event.
    let action: InputAction | undefined;
    if (event.action) {
      action = event.action;
    } else {
      // Look up binding by device + code.
      for (const [, binding] of this.bindings) {
        if (binding.device !== event.device) continue;
        if (event.axis && binding.axis === event.axis) {
          action = binding.action;
          break;
        }
        if (event.action === undefined && binding.key && 'key' in event) {
          // handled by explicit action path
        }
      }
    }

    if (action && event.pressed !== undefined) {
      if (event.pressed) {
        this.pressAction(action, event.timestampMs);
      } else {
        this.releaseAction(action, event.timestampMs);
      }
      result.action = action;
      result.pressed = event.pressed;

      // Feed into combat buffer for queued abilities.
      if (this.combatBuffer && event.pressed) {
        this.combatBuffer.press(action, event.timestampMs, event.device);
      }
    }

    // Axis handling.
    if (event.axis && event.value !== undefined) {
      const deadzone = this.getDeadzone(event.axis);
      const v = Math.abs(event.value) < deadzone ? 0 : event.value;
      this.axisValues.set(event.axis, v);
    }

    // Combo detection on press.
    if (action && event.pressed) {
      const combo = this.detectCombo(action, event.timestampMs);
      if (combo) result.combo = combo;
    }

    return result;
  }

  /** Current action state snapshot. */
  getActionState(action: InputAction, nowMs: number): ActionState {
    const pressed = this.pressedActions.has(action);
    const pressedAt = this.actionPressedAt.get(action);
    const releasedAt = this.actionReleasedAt.get(action);
    const holdMs = pressed && pressedAt !== undefined ? nowMs - pressedAt : 0;
    return {
      action,
      pressed,
      justPressed: pressed && pressedAt !== undefined && nowMs - pressedAt < 16,
      justReleased: !pressed && releasedAt !== undefined && nowMs - releasedAt < 16,
      holdMs,
    };
  }

  /** Current axis state. */
  getAxisState(axis: InputAxis): AxisState {
    return { axis, value: this.axisValues.get(axis) ?? 0 };
  }

  /** All currently pressed actions. */
  get pressedActionsList(): readonly InputAction[] {
    return [...this.pressedActions];
  }

  /** Consume the next buffered combat input (delegates to CombatInputBuffer). */
  consumeBufferedInput(nowMs: number): { readonly abilityId: string; readonly pressedAt: number } | null {
    if (!this.combatBuffer) return null;
    return this.combatBuffer.consume(nowMs);
  }

  /** Whether the combat buffer is in recovery (input locked). */
  isBufferRecovering(nowMs: number): boolean {
    return !!this.combatBuffer && this.combatBuffer.isRecovering(nowMs);
  }

  /** Combat buffer recovery end time. */
  get bufferRecoveryEnd(): number {
    return this.combatBuffer ? this.combatBuffer.recoveryEnd : -Infinity;
  }

  // ─── Internal ──────────────────────────────────────────────────────────

  private pressAction(action: InputAction, at: number): void {
    this.pressedActions.add(action);
    this.actionPressedAt.set(action, at);
    this.actionReleasedAt.delete(action);
    this.comboHistory.push({ action, at });
    this.pruneComboHistory(at);
  }

  private releaseAction(action: InputAction, at: number): void {
    this.pressedActions.delete(action);
    this.actionReleasedAt.set(action, at);
    this.actionPressedAt.delete(action);
  }

  private getDeadzone(axis: InputAxis): number {
    for (const binding of this.bindings.values()) {
      if (binding.axis === axis) return binding.deadzone ?? 0.15;
    }
    return 0.15;
  }

  private pruneComboHistory(nowMs: number): void {
    const cutoff = nowMs - 1000; // 1s combo memory
    while (this.comboHistory.length > 0 && this.comboHistory[0].at < cutoff) {
      this.comboHistory.shift();
    }
  }

  private detectCombo(action: InputAction, at: number): ComboMatch | null {
    if (this.comboDefs.size === 0) return null;

    // Check each registered combo for a match ending at this action.
    for (const combo of this.comboDefs.values()) {
      const steps = combo.steps;
      if (steps.length === 0) continue;
      const lastStep = steps[steps.length - 1];
      if (lastStep.action !== action) continue;

      // Verify the full sequence is present in history, in order, within windows.
      if (this.matchesCombo(combo, at)) {
        // Reset combo state after a match.
        this.activeCombo = null;
        return { comboId: combo.id, completedAt: at };
      }
    }

    // Track partial combo progress.
    this.updatePartialCombo(action, at);
    return null;
  }

  private matchesCombo(combo: ComboDef, at: number): boolean {
    const steps = combo.steps;
    const history = this.comboHistory;
    if (history.length < steps.length) return false;

    // Try to find the steps as a subsequence ending at `at`.
    let stepIdx = steps.length - 1;
    let histIdx = history.length - 1;
    let lastMatchAt = at;

    while (stepIdx >= 0 && histIdx >= 0) {
      const step = steps[stepIdx];
      const entry = history[histIdx];
      if (entry.action === step.action) {
        const window = step.windowMs ?? 500;
        if (lastMatchAt - entry.at > window) return false;
        lastMatchAt = entry.at;
        stepIdx -= 1;
      }
      histIdx -= 1;
    }
    return stepIdx < 0;
  }

  private updatePartialCombo(action: InputAction, at: number): void {
    // If we're mid-combo and this action matches the next expected step, advance.
    if (!this.activeCombo) {
      // Look for combos starting with this action.
      for (const combo of this.comboDefs.values()) {
        if (combo.steps[0]?.action === action) {
          this.activeCombo = { comboId: combo.id, stepIndex: 0, lastAt: at };
          return;
        }
      }
      return;
    }

    const combo = this.comboDefs.get(this.activeCombo.comboId);
    if (!combo) {
      this.activeCombo = null;
      return;
    }

    const nextStep = combo.steps[this.activeCombo.stepIndex + 1];
    if (!nextStep) return;
    if (nextStep.action !== action) {
      // Wrong action breaks the combo; maybe this action starts a new combo.
      this.activeCombo = null;
      this.updatePartialCombo(action, at);
      return;
    }
    const window = nextStep.windowMs ?? 500;
    if (at - this.activeCombo.lastAt > window) {
      this.activeCombo = null;
      return;
    }

    this.activeCombo.stepIndex += 1;
    this.activeCombo.lastAt = at;
    if (this.activeCombo.stepIndex >= combo.steps.length - 1) {
      // Combo complete.
    }
  }

  /** Number of registered bindings. */
  get bindingCount(): number {
    return this.bindings.size;
  }

  /** Number of registered combos. */
  get comboCount(): number {
    return this.comboDefs.size;
  }
}
