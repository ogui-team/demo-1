/**
 * THE STATE MACHINE: a state → clip map with a transition table.
 *
 * Two things are pinned here, and both of them are the difference between a
 * state machine and a variable that changes:
 *
 *   1. A transition that the table does not allow is REFUSED, and the refusal
 *      is observable. A machine that accepts every transition is not a state
 *      machine, and one that silently reinterprets a refused transition is a
 *      machine whose table is a comment.
 *
 *   2. A state that is not in the table stays unknown. It is counted, not
 *      filed under a default — a fallback would hide every typo and every
 *      stale state name under one clip.
 */

import { describe, expect, it } from 'vitest';
import { AnimationStateMachine, type AnimationStateTable } from '../../../client/src/2-systems/gameplay/systems/animation/AnimationStateMachine';

const STATES: AnimationStateTable = {
  idle: {
    clip: 'Idle',
    loop: true,
    transitions: { walk: { blendTime: 0.3 } },
  },
  walk: {
    clip: 'Walk',
    loop: true,
    speed: 1.2,
    transitions: { run: {}, idle: {} },
  },
  run: {
    clip: 'Run',
    loop: true,
    transitions: { idle: {} },
  },
  attack: {
    clip: 'Attack',
    loop: false,
    blendTime: 0.05,
  },
};

describe('AnimationStateMachine', () => {
  it('starts in the first state of the table, or the one it is given', () => {
    expect(new AnimationStateMachine(STATES).state).toBe('idle');
    expect(new AnimationStateMachine(STATES, 'walk').state).toBe('walk');
  });

  it('resolves a state to its clip', () => {
    const machine = new AnimationStateMachine(STATES);
    expect(machine.clipFor('walk')).toBe('Walk');
    expect(machine.clipFor('run')).toBe('Run');
  });

  it('leaves an unknown state unknown', () => {
    const machine = new AnimationStateMachine(STATES);
    expect(machine.resolve('sprint')).toBeNull();
    expect(machine.clipFor('sprint')).toBeNull();
    expect(machine.clipFor(undefined)).toBeNull();
  });

  it('allows a transition the table names', () => {
    const machine = new AnimationStateMachine(STATES);
    expect(machine.canTransitionTo('walk')).toBe(true);
    expect(machine.transitionTo('walk')).toBe('walk');
    expect(machine.state).toBe('walk');
  });

  it('REFUSES a transition the table does not name, and says so', () => {
    const machine = new AnimationStateMachine(STATES);
    // idle → attack is not in idle's transition table.
    expect(machine.canTransitionTo('attack')).toBe(false);
    expect(machine.transitionTo('attack')).toBeNull();
    // The state did not move.
    expect(machine.state).toBe('idle');
  });

  it('refuses a transition to a state that does not exist at all', () => {
    const machine = new AnimationStateMachine(STATES);
    expect(machine.transitionTo('sprint')).toBeNull();
    expect(machine.state).toBe('idle');
  });

  it('treats a state with no transition table as terminal', () => {
    const machine = new AnimationStateMachine(STATES, 'attack');
    expect(machine.state).toBe('attack');
    // 'attack' names no transitions, so nothing follows it.
    expect(machine.canTransitionTo('idle')).toBe(false);
    expect(machine.transitionTo('idle')).toBeNull();
    expect(machine.state).toBe('attack');
  });

  it('resolves the blend time of the transition, the state, then the fallback', () => {
    const machine = new AnimationStateMachine(STATES);

    // idle → walk: the TRANSITION's blend time wins.
    expect(machine.blendTimeFor('walk', 0.9)).toBe(0.3);

    // walk → run: the transition says nothing, so the TARGET STATE's
    // blend time is used — and 'run' has none, so the caller's fallback.
    machine.transitionTo('walk');
    expect(machine.blendTimeFor('run', 0.9)).toBe(0.9);

    // A state with its own blend time.
    expect(machine.blendTimeFor('attack', 0.9)).toBe(0.05);

    // An unknown state has no blend time at all.
    expect(machine.blendTimeFor('sprint', 0.9)).toBeNull();
  });

  it('is empty rather than broken when there are no states', () => {
    const machine = new AnimationStateMachine({});
    expect(machine.state).toBeNull();
    expect(machine.hasState).toBe(false);
    expect(machine.transitionTo('idle')).toBeNull();
  });
});
