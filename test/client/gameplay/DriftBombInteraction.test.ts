/**
 * DRIFT BOMB MODE — Plant/Defuse/Cancel unit tests
 * Regression protection for the M7 Drift Bomb interaction layer.
 *
 * THE SUBJECT MOVED, AND IT MOVED TO THE RIGHT PLACE
 * -------------------------------------------
 * These cases used to call `DriftBombMode.attemptPlant`, `attemptDefuse` and
 * `cancelDefuse`. Those methods are gone — the interaction layer was split, and
 * the mode kept only the round-manager accessor.
 *
 * What was left on the round manager was the PHASE check alone. The team and
 * aliveness checks ended up in `DriftBombLocalController`'s mouse handler,
 * which means they were enforced on the machine that clicked and on no other
 * machine, and they were not enforced at all for anyone the local controller
 * does not represent.
 *
 * The rules are now where the state they read is: the round manager owns
 * `attackers`, `defenders`, `alivePlayers` and `eliminatedPlayers`, so it owns
 * "may this player plant". And the cancel — which no layer had — is a
 * round-phase rule, so it is a round-phase rule.
 *
 * The cases below are the SAME rules, asserted against the layer that enforces
 * them.
 */

import { describe, it, expect } from 'vitest';
import { DriftBombMode } from '../../../client/src/2-systems/gameplay/modes/DriftBombMode';

function makeMode(): DriftBombMode {
  return new DriftBombMode();
}

describe('DriftBombMode — plantBomb', () => {
  it('rejects plant when not in action phase', () => {
    const mode = makeMode();
    const rm = mode.getRoundManager();
    const ok = rm.plantBomb('attacker1', { x: 0, y: 0, z: 0, epoch: 0 });
    expect(ok).toBe(false);
  });

  it('rejects plant when player is not an attacker', () => {
    const mode = makeMode();
    const rm = mode.getRoundManager();
    rm.enterActionPhase();
    const ok = rm.plantBomb('attacker1', { x: 0, y: 0, z: 0, epoch: 0 });
    expect(ok).toBe(false);
  });

  it('accepts plant from attacker in action phase', () => {
    const mode = makeMode();
    const rm = mode.getRoundManager();
    rm.initializeMatch(['attacker1', 'defender1']);
    rm.enterActionPhase();

    const ok = rm.plantBomb('attacker1', { x: 50, y: 0, z: 50, epoch: 1 });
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

    rm.eliminatePlayer('attacker1');
    const ok = rm.plantBomb('attacker1', { x: 0, y: 0, z: 0, epoch: 0 });
    expect(ok).toBe(false);
  });
});

describe('DriftBombMode — startDefuse', () => {
  it('rejects defuse when not in drifting or action phase', () => {
    const mode = makeMode();
    const rm = mode.getRoundManager();
    rm.initializeMatch(['attacker1', 'defender1']);
    rm.enterBuyPhase();

    const ok = rm.startDefuse('defender1');
    expect(ok).toBe(false);
  });

  it('rejects defuse when player is not a defender', () => {
    const mode = makeMode();
    const rm = mode.getRoundManager();
    rm.initializeMatch(['attacker1', 'defender1']);
    rm.enterActionPhase();

    const ok = rm.startDefuse('attacker1');
    expect(ok).toBe(false);
  });

  it('accepts defuse from defender in drifting phase', () => {
    const mode = makeMode();
    const rm = mode.getRoundManager();
    rm.initializeMatch(['attacker1', 'defender1']);
    rm.enterActionPhase();
    rm.startBombDrift();

    const ok = rm.startDefuse('defender1');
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

    const ok = rm.startDefuse('defender1');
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
    const ok = rm.startDefuse('defender1');
    expect(ok).toBe(false);
  });
});

describe('DriftBombMode — cancelDefuse', () => {
  it('no-op when not defusing', () => {
    const mode = makeMode();
    const rm = mode.getRoundManager();
    rm.initializeMatch(['attacker1', 'defender1']);
    rm.enterActionPhase();

    rm.cancelDefuse('defender1');
    const state = rm.getState();
    expect(state.phase).toBe('action_phase');
  });

  it('no-op when player is not the defuser', () => {
    const mode = makeMode();
    const rm = mode.getRoundManager();
    rm.initializeMatch(['attacker1', 'defender1']);
    rm.enterActionPhase();
    rm.startBombDrift();
    rm.startDefuse('defender1');

    rm.cancelDefuse('attacker1');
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
    rm.startDefuse('defender1');

    rm.cancelDefuse('defender1');
    const state = rm.getState();
    expect(state.phase).toBe('drifting');
  });
});
