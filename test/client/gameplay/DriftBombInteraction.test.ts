/**
 * DRIFT BOMB MODE — Plant/Defuse/Cancel unit tests
 * Regression protection for the M7 Drift Bomb interaction layer.
 */

import { describe, it, expect } from 'vitest';
import { DriftBombMode } from '../../../client/src/2-systems/gameplay/modes/DriftBombMode';

function makeMode(): DriftBombMode {
  return new DriftBombMode();
}

describe('DriftBombMode — attemptPlant', () => {
  it('rejects plant when not in action phase', () => {
    const mode = makeMode();
    // Default phase is idle
    const ok = mode.attemptPlant('attacker1', { x: 0, y: 0, z: 0, epoch: 0 });
    expect(ok).toBe(false);
  });

  it('rejects plant when player is not an attacker', () => {
    const mode = makeMode();
    const rm = mode.getRoundManager();
    rm.enterActionPhase();
    // No players assigned yet — getTeam returns null
    const ok = mode.attemptPlant('attacker1', { x: 0, y: 0, z: 0, epoch: 0 });
    expect(ok).toBe(false);
  });

  it('accepts plant from attacker in action phase', () => {
    const mode = makeMode();
    const rm = mode.getRoundManager();
    rm.initializeMatch(['attacker1', 'defender1']);
    rm.enterActionPhase();

    const ok = mode.attemptPlant('attacker1', { x: 50, y: 0, z: 50, epoch: 1 });
    expect(ok).toBe(true);

    const state = rm.getState();
    expect(state.phase).toBe('planting');
    expect(state.bombPlantedBy).toBe('attacker1');
    expect(state.bombPosition).toEqual({ x: 50, y: 0, z: 50, epoch: 1 });
  });

  it('rejects plant from dead player', () => {
    const mode = makeMode();
    const rm = mode.getRoundManager();
    rm.initializeMatch(['attacker1', 'defender1']);
    rm.enterActionPhase();

    // Eliminate the attacker first
    rm.eliminatePlayer('attacker1');
    const ok = mode.attemptPlant('attacker1', { x: 0, y: 0, z: 0, epoch: 0 });
    expect(ok).toBe(false);
  });
});

describe('DriftBombMode — attemptDefuse', () => {
  it('rejects defuse when not in drifting or action phase', () => {
    const mode = makeMode();
    const rm = mode.getRoundManager();
    rm.initializeMatch(['attacker1', 'defender1']);
    rm.enterBuyPhase();

    const ok = mode.attemptDefuse('defender1');
    expect(ok).toBe(false);
  });

  it('rejects defuse when player is not a defender', () => {
    const mode = makeMode();
    const rm = mode.getRoundManager();
    rm.initializeMatch(['attacker1', 'defender1']);
    rm.enterActionPhase();

    const ok = mode.attemptDefuse('attacker1');
    expect(ok).toBe(false);
  });

  it('accepts defuse from defender in drifting phase', () => {
    const mode = makeMode();
    const rm = mode.getRoundManager();
    rm.initializeMatch(['attacker1', 'defender1']);
    rm.enterActionPhase();
    rm.startBombDrift(); // phase -> drifting

    const ok = mode.attemptDefuse('defender1');
    expect(ok).toBe(true);

    const state = rm.getState();
    expect(state.phase).toBe('defusing');
    expect(state.defusingBy).toBe('defender1');
  });

  it('accepts defuse from defender in action phase', () => {
    const mode = makeMode();
    const rm = mode.getRoundManager();
    rm.initializeMatch(['attacker1', 'defender1']);
    rm.enterActionPhase();

    const ok = mode.attemptDefuse('defender1');
    expect(ok).toBe(true);

    const state = rm.getState();
    expect(state.phase).toBe('defusing');
  });

  it('rejects defuse from dead player', () => {
    const mode = makeMode();
    const rm = mode.getRoundManager();
    rm.initializeMatch(['attacker1', 'defender1']);
    rm.enterActionPhase();
    rm.startBombDrift();

    rm.eliminatePlayer('defender1');
    const ok = mode.attemptDefuse('defender1');
    expect(ok).toBe(false);
  });
});

describe('DriftBombMode — cancelDefuse', () => {
  it('no-op when not defusing', () => {
    const mode = makeMode();
    const rm = mode.getRoundManager();
    rm.initializeMatch(['attacker1', 'defender1']);
    rm.enterActionPhase();

    mode.cancelDefuse('defender1');
    const state = rm.getState();
    expect(state.phase).toBe('action_phase');
  });

  it('no-op when player is not the defuser', () => {
    const mode = makeMode();
    const rm = mode.getRoundManager();
    rm.initializeMatch(['attacker1', 'defender1']);
    rm.enterActionPhase();
    rm.startBombDrift();
    mode.attemptDefuse('defender1'); // phase -> defusing, defusingBy = defender1

    mode.cancelDefuse('attacker1'); // attacker is not the defuser
    const state = rm.getState();
    expect(state.phase).toBe('defusing');
    expect(state.defusingBy).toBe('defender1');
  });

  it('returns to drifting when defuser cancels', () => {
    const mode = makeMode();
    const rm = mode.getRoundManager();
    rm.initializeMatch(['attacker1', 'defender1']);
    rm.enterActionPhase();
    rm.startBombDrift();
    mode.attemptDefuse('defender1'); // phase -> defusing

    mode.cancelDefuse('defender1');
    const state = rm.getState();
    expect(state.phase).toBe('drifting');
  });
});

