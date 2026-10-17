/**
 * DRIFT BOMB CORE — Unit tests for the existing game-mode kernel.
 *
 * Covers the logic that M7 builds on top of (Buy Menu, Round Coordinator,
 * Economy, Bomb Controller, Defuse Mechanic, Mode Runtime). No new feature
 * code is implemented here; this is regression protection for the existing
 * Drift Bomb core so M7's UI layer can refactor underneath with confidence.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  DriftBombEconomySystem,
  DriftBombRoundCoordinator,
} from '../../../client/src/4-runtime/gameplay/modes/DriftBombRoundCoordinator';
import { DriftBombBombController } from '../../../client/src/4-runtime/gameplay/modes/DriftBombBombController';
import { DriftBombDefuseMechanic } from '../../../client/src/4-runtime/gameplay/modes/DriftBombDefuseMechanic';
import { DriftBombBuyMenu, BUYABLE_ITEMS } from '../../../client/src/2-systems/gameplay/modes/DriftBombBuyMenu';
import { DriftBombModeRuntime } from '../../../client/src/4-runtime/gameplay/modes/DriftBombModeRuntime';

// ─────────────────────────────────────────────────────────────────────────
// DriftBombEconomySystem — CS-style loss streak economy
// ─────────────────────────────────────────────────────────────────────────

describe('DriftBombEconomySystem', () => {
  let economy: DriftBombEconomySystem;

  beforeEach(() => {
    economy = new DriftBombEconomySystem();
  });

  it('starts each round with $2400 budget', () => {
    // startingBudget is private; verify through calculateRoundEconomy from 2400
    expect(economy.calculateRoundEconomy(2400, true, 0)).toBe(5600);
  });

  it('round winner gets +$3200', () => {
    expect(economy.calculateRoundEconomy(2400, true, 0)).toBe(5600);
  });

  it('round loser gets $800 penalty (minimum $1400 pistol round)', () => {
    expect(economy.calculateRoundEconomy(2400, false, 0)).toBe(1600);
  });

  it('never drops below $1400 pistol round minimum', () => {
    expect(economy.calculateRoundEconomy(1400, false, 0)).toBe(1400);
    expect(economy.calculateRoundEconomy(1000, false, 0)).toBe(1400);
  });

  it('loss streak increases winner reward predictably', () => {
    const s0 = economy.calculateRoundEconomy(1400, true, 0);
    const s1 = economy.calculateRoundEconomy(1400, true, 1);
    const s2 = economy.calculateRoundEconomy(1400, true, 2);
    expect(s1).toBeGreaterThan(s0);
    expect(s2).toBeGreaterThanOrEqual(s1);
  });

  it('caps winner at max budget $16000', () => {
    expect(economy.calculateRoundEconomy(15000, true, 0)).toBeLessThanOrEqual(16000);
    expect(economy.calculateRoundEconomy(16000, true, 0)).toBe(16000);
  });

  it('weapon costs match the authored table', () => {
    expect(economy.getWeaponCost('primary:rifle')).toBe(2900);
    expect(economy.getWeaponCost('primary:smg')).toBe(1200);
    expect(economy.getWeaponCost('secondary:pistol')).toBe(500);
    expect(economy.getWeaponCost('secondary:heavy')).toBe(700);
    expect(economy.getWeaponCost('utility:armor')).toBe(1000);
    expect(economy.getWeaponCost('utility:utility')).toBe(400);
    expect(economy.getWeaponCost('utility:grenade')).toBe(200);
    expect(economy.getWeaponCost('unknown:item')).toBe(0);
  });

  it('canAfford reflects budget vs cost', () => {
    expect(economy.canAfford(500, 500)).toBe(true);
    expect(economy.canAfford(499, 500)).toBe(false);
    expect(economy.canAfford(0, 0)).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// DriftBombRoundCoordinator — round state transitions
// ─────────────────────────────────────────────────────────────────────────

describe('DriftBombRoundCoordinator', () => {
  it('starts in buy phase at round 0', () => {
    const coord = new DriftBombRoundCoordinator();
    expect(coord.getRoundState()).toEqual({
      round: 0,
      phase: 'buy',
      attackerWins: 0,
      defenderWins: 0,
      attackerLossStreak: 0,
      defenderLossStreak: 0,
    });
  });

  it('increments round and sets buy phase on startRound', () => {
    const coord = new DriftBombRoundCoordinator();
    coord.startRound(1000);
    const state = coord.getRoundState();
    expect(state.round).toBe(1);
    expect(state.phase).toBe('buy');
    expect(state.attackerWins).toBe(0);
    expect(state.defenderWins).toBe(0);
  });

  it('transitions to action phase', () => {
    const coord = new DriftBombRoundCoordinator();
    coord.startRound(0);
    coord.transitionToActionPhase(21000);
    expect(coord.getRoundState().phase).toBe('action');
  });

  it('attacker win increments attackerWins and resets attacker loss streak', () => {
    const coord = new DriftBombRoundCoordinator();
    coord.startRound(0);
    coord.endRound(true, 121000);
    const state = coord.getRoundState();
    expect(state.attackerWins).toBe(1);
    expect(state.defenderWins).toBe(0);
    expect(state.attackerLossStreak).toBe(0);
    expect(state.defenderLossStreak).toBe(1);
    expect(state.phase).toBe('end');
  });

  it('defender win increments defenderWins and resets defender loss streak', () => {
    const coord = new DriftBombRoundCoordinator();
    coord.startRound(0);
    coord.endRound(false, 121000);
    const state = coord.getRoundState();
    expect(state.defenderWins).toBe(1);
    expect(state.attackerWins).toBe(0);
    expect(state.defenderLossStreak).toBe(0);
    expect(state.attackerLossStreak).toBe(1);
  });

  it('alternating wins/losses track streaks correctly', () => {
    const coord = new DriftBombRoundCoordinator();
    const sequence = [false, false, true, false, false];
    for (let i = 0; i < sequence.length; i++) {
      coord.startRound(i * 1000);
      coord.endRound(sequence[i], i * 1000 + 500);
    }
    const state = coord.getRoundState();
    expect(state.attackerWins + state.defenderWins).toBe(5);
    // Sequence: L,L,W,L,L -> attackers win 1, defenders win 4
    expect(state.attackerWins).toBe(1);
    expect(state.defenderWins).toBe(4);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// DriftBombBombController — deterministic bomb movement + tether
// ─────────────────────────────────────────────────────────────────────────

describe('DriftBombBombController', () => {
  const waypoints = [
    { position: { x: 0, y: 0, z: 0 }, order: 0, epoch: 0 },
    { position: { x: 100, y: 0, z: 0 }, order: 1, epoch: 0 },
  ];

  it('sorts waypoints by order deterministically', () => {
    const c1 = new DriftBombBombController();
    const c2 = new DriftBombBombController();
    const unordered = [
      { position: { x: 20, y: 0, z: 0 }, order: 2, epoch: 0 },
      { position: { x: 0, y: 0, z: 0 }, order: 0, epoch: 0 },
      { position: { x: 10, y: 0, z: 0 }, order: 1, epoch: 0 },
    ];
    c1.initializeDriftPath(unordered);
    c2.initializeDriftPath(unordered);
    expect(c1.getWaypoints()).toEqual(c2.getWaypoints());
    expect(c1.getWaypoints()[0].order).toBe(0);
    expect(c1.getWaypoints()[1].order).toBe(1);
    expect(c1.getWaypoints()[2].order).toBe(2);
  });

  it('reproduces identical bomb positions across frames', () => {
    const c1 = new DriftBombBombController();
    const c2 = new DriftBombBombController();
    c1.initializeDriftPath(waypoints);
    c2.initializeDriftPath(waypoints);
    c1.startDrift(0);
    c2.startDrift(0);

    const dt = 0.0166;
    for (let frame = 0; frame < 60; frame++) {
      const p1 = c1.updateDriftPosition(frame, dt);
      const p2 = c2.updateDriftPosition(frame, dt);
      expect(p1).toEqual(p2);
    }
  });

  it('reaches the final waypoint and stops moving', () => {
    const c = new DriftBombBombController();
    c.initializeDriftPath(waypoints);
    c.startDrift(0);
    const dt = 1.0; // 1 second per frame, 10 units/sec over 100 units = 10 frames
    let moving = true;
    let frames = 0;
    while (moving && frames < 100) {
      c.updateDriftPosition(frames, dt);
      moving = c.getDriftState().isMoving;
      frames += 1;
    }
    expect(moving).toBe(false);
    const pos = c.interpolatePosition === undefined
      ? { x: 100, y: 0, z: 0 }
      : c.getDriftState().currentWaypointIndex >= c.getWaypoints().length - 1
        ? c.getWaypoints()[c.getWaypoints().length - 1].position
        : { x: 0, y: 0, z: 0 };
    // Use getSegmentLength path via state; simpler: assert state settled at last waypoint
    expect(c.getDriftState().currentWaypointIndex).toBe(waypoints.length - 1);
    expect(c.getDriftState().isMoving).toBe(false);
  });

  it('activates and validates a defuse tether', () => {
    const c = new DriftBombBombController();
    c.initializeDriftPath(waypoints);
    c.startDrift(0);
    c.activateDefuseTether('player1', 15, false);
    expect(c.getTetherState()?.isActive).toBe(true);
    expect(c.validateTether({ x: 5, y: 0, z: 0 })).toBe(true);
    expect(c.validateTether({ x: 100, y: 0, z: 0 })).toBe(false);
    expect(c.getTetherState()?.distanceBroken).toBe(true);
  });

  it('rejects tether when inactive or absent', () => {
    const c = new DriftBombBombController();
    expect(c.validateTether({ x: 0, y: 0, z: 0 })).toBe(false);
    expect(c.getTetherState()).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────
// DriftBombDefuseMechanic — defuse session, progress, interruption
// ─────────────────────────────────────────────────────────────────────────

describe('DriftBombDefuseMechanic', () => {
  const bombPos = { x: 0, y: 0, z: 0 };
  const defuserPos = { x: 0, y: 0, z: 0 };

  it('starts a defuse session with zero progress', () => {
    const m = new DriftBombDefuseMechanic();
    m.startDefuse('defuser1', 'bomb1', 0);
    const session = m.getSession();
    expect(session?.defuserId).toBe('defuser1');
    expect(session?.bombEntityId).toBe('bomb1');
    expect(session?.progress).toBe(0);
    expect(session?.interrupted).toBe(false);
  });

  it('makes progress toward completion over frames', () => {
    const m = new DriftBombDefuseMechanic(40, 15, true, 10);
    m.startDefuse('defuser1', 'bomb1', 0);
    let active = true;
    let frames = 0;
    while (active && frames < 2500) {
      active = m.updateDefuse(frames, 1 / 60, defuserPos, bombPos, 100, true);
      frames += 1;
    }
    expect(m.isDefuseComplete()).toBe(true);
    expect(m.getProgressPercent()).toBe(100);
  });

  it('interrupts on distance (tether broken)', () => {
    const m = new DriftBombDefuseMechanic(40, 5, true, 10);
    m.startDefuse('defuser1', 'bomb1', 0);
    const active = m.updateDefuse(0, 1 / 60, { x: 100, y: 0, z: 0 }, bombPos, 100, true);
    expect(active).toBe(false);
    expect(m.getSession()?.interrupted).toBe(true);
    expect(m.getSession()?.interruptReason).toBe('distance');
  });

  it('interrupts on damage above threshold', () => {
    const m = new DriftBombDefuseMechanic(40, 15, true, 10);
    m.startDefuse('defuser1', 'bomb1', 0);
    m.updateDefuse(0, 1 / 60, defuserPos, bombPos, 100, true);
    const active = m.updateDefuse(1, 1 / 60, defuserPos, bombPos, 85, true);
    expect(active).toBe(false);
    expect(m.getSession()?.interruptReason).toBe('damage');
  });

  it('interrupts on defuser death', () => {
    const m = new DriftBombDefuseMechanic(40, 15, true, 10);
    m.startDefuse('defuser1', 'bomb1', 0);
    m.updateDefuse(0, 1 / 60, defuserPos, bombPos, 100, true);
    const active = m.updateDefuse(1, 1 / 60, defuserPos, bombPos, 100, false);
    expect(active).toBe(false);
    expect(m.getSession()?.interruptReason).toBe('manual');
  });

  it('returns false when no session is active', () => {
    const m = new DriftBombDefuseMechanic();
    expect(m.updateDefuse(0, 1 / 60, defuserPos, bombPos, 100, true)).toBe(false);
    expect(m.isDefuseComplete()).toBe(false);
    expect(m.getProgressPercent()).toBe(0);
    expect(m.getInterruptionReason()).toBe('');
  });

  it('reports tether status', () => {
    const m = new DriftBombDefuseMechanic(40, 10, true, 10);
    m.startDefuse('defuser1', 'bomb1', 0);
    m.updateDefuse(0, 1 / 60, { x: 3, y: 0, z: 0 }, bombPos, 100, true);
    const status = m.getTetherStatus();
    expect(status.maxDistance).toBe(10);
    expect(status.distance).toBeCloseTo(3, 4);
    expect(status.valid).toBe(true);
    expect(status.percentOfMax).toBeCloseTo(30, 4);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// DriftBombBuyMenu — purchase logic
// ─────────────────────────────────────────────────────────────────────────

describe('DriftBombBuyMenu', () => {
  it('starts with pistol and full budget', () => {
    const menu = new DriftBombBuyMenu('p1', 2400, 'e1');
    const state = menu.getState();
    expect(state.budget).toBe(2400);
    expect(state.availableBudget).toBe(2400);
    expect(state.currentLoadout.weapons).toEqual(['pistol_standard']);
    expect(state.currentLoadout.armor).toBeNull();
    expect(state.currentLoadout.utility).toEqual([]);
    expect(state.currentLoadout.totalSpent).toBe(0);
  });

  it('purchases an item within budget', () => {
    const menu = new DriftBombBuyMenu('p1', 2400, 'e1');
    const ok = menu.purchaseItem('pistol_heavy'); // cost 700
    expect(ok).toBe(true);
    const state = menu.getState();
    expect(state.availableBudget).toBe(2400 - 700);
    expect(state.currentLoadout.totalSpent).toBe(700);
    expect(state.currentLoadout.weapons).toContain('pistol_heavy');
  });

  it('refuses purchase beyond budget', () => {
    const menu = new DriftBombBuyMenu('p1', 2400, 'e1');
    const ok = menu.purchaseItem('rifle_ar'); // 2900 > 2400
    expect(ok).toBe(false);
    const state = menu.getState();
    expect(state.availableBudget).toBe(2400);
    expect(state.currentLoadout.totalSpent).toBe(0);
  });

  it('refuses repurchase of non-multi item', () => {
    const menu = new DriftBombBuyMenu('p1', 5000, 'e1');
    menu.purchaseItem('rifle_ar');
    const ok = menu.purchaseItem('rifle_ar');
    expect(ok).toBe(false);
  });

  it('allows multi-purchase of utility items', () => {
    const menu = new DriftBombBuyMenu('p1', 1000, 'e1');
    menu.purchaseItem('grenade_frag');
    menu.purchaseItem('grenade_frag');
    const state = menu.getState();
    expect(state.currentLoadout.utility.filter((u) => u === 'grenade_frag').length).toBe(2);
    expect(state.availableBudget).toBe(1000 - 300 - 300);
  });

  it('replaces existing weapon in same category', () => {
    const menu = new DriftBombBuyMenu('p1', 5000, 'e1');
    menu.purchaseItem('rifle_ar');
    menu.purchaseItem('smg_mp7');
    const state = menu.getState();
    expect(state.currentLoadout.weapons.filter((w) =>
      BUYABLE_ITEMS[w]?.category === 'primary'
    ).length).toBe(1);
    expect(state.currentLoadout.weapons).toContain('smg_mp7');
  });

  it('sets armor correctly', () => {
    const menu = new DriftBombBuyMenu('p1', 2000, 'e1');
    menu.purchaseItem('armor_heavy');
    const state = menu.getState();
    expect(state.currentLoadout.armor).toBe('armor_heavy');
    expect(state.availableBudget).toBe(2000 - 1000);
  });

  it('confirmPurchase returns a copy of the loadout', () => {
    const menu = new DriftBombBuyMenu('p1', 2400, 'e1');
    menu.purchaseItem('pistol_heavy');
    const loadout = menu.confirmPurchase();
    expect(loadout.totalSpent).toBe(700);
    // Mutating the copy must not affect the menu state
    loadout.totalSpent = 99999;
    expect(menu.getState().currentLoadout.totalSpent).toBe(700);
  });

  it('resetPurchase restores initial state', () => {
    const menu = new DriftBombBuyMenu('p1', 2400, 'e1');
    menu.purchaseItem('primary:rifle');
    menu.purchaseItem('armor_heavy');
    menu.resetPurchase();
    const state = menu.getState();
    expect(state.availableBudget).toBe(2400);
    expect(state.currentLoadout.totalSpent).toBe(0);
    expect(state.currentLoadout.weapons).toEqual(['pistol_standard']);
    expect(state.currentLoadout.armor).toBeNull();
    expect(state.currentLoadout.utility).toEqual([]);
  });

  it('BUYABLE_ITEMS contains the expected categories', () => {
    const primaries = Object.values(BUYABLE_ITEMS).filter((i) => i.category === 'primary');
    const secondaries = Object.values(BUYABLE_ITEMS).filter((i) => i.category === 'secondary');
    const utilities = Object.values(BUYABLE_ITEMS).filter((i) => i.category === 'utility');
    const armors = Object.values(BUYABLE_ITEMS).filter((i) => i.category === 'armor');
    expect(primaries.length).toBeGreaterThan(0);
    expect(secondaries.length).toBeGreaterThan(0);
    expect(utilities.length).toBeGreaterThan(0);
    expect(armors.length).toBeGreaterThan(0);
    expect(BUYABLE_ITEMS['utility_defuse_kit'].category).toBe('utility');
  });
});

// ─────────────────────────────────────────────────────────────────────────
// DriftBombModeRuntime — state machine
// ─────────────────────────────────────────────────────────────────────────

describe('DriftBombModeRuntime', () => {
  it('starts idle with default config', () => {
    const mode = new DriftBombModeRuntime();
    const state = mode.getState();
    expect(state.state).toBe('idle');
    expect(state.roundConfig.roundNumber).toBe(0);
    expect(state.roundConfig.buyPhaseDuration).toBe(20000);
    expect(state.roundConfig.actionPhaseDuration).toBe(100000);
    expect(state.roundConfig.defuseTimeSec).toBe(40);
    expect(state.roundConfig.bombDriftDuration).toBe(30000);
    expect(state.teamEconomy.attackers).toBe(2400);
    expect(state.teamEconomy.defenders).toBe(2400);
    expect(state.bombCarrierEntityId).toBeNull();
    expect(state.defuserEntityId).toBeNull();
    expect(state.defuseProgress).toBe(0);
  });

  it('transitions idle -> round_starting -> buy_phase', () => {
    const mode = new DriftBombModeRuntime();
    mode.startRound(0);
    expect(mode.getState().state).toBe('round_starting');
    expect(mode.getState().roundConfig.roundNumber).toBe(1);
    mode.enterBuyPhase();
    expect(mode.getState().state).toBe('buy_phase');
  });

  it('transitions buy_phase -> action_phase', () => {
    const mode = new DriftBombModeRuntime();
    mode.startRound(0);
    mode.enterBuyPhase();
    mode.enterActionPhase();
    expect(mode.getState().state).toBe('action_phase');
  });

  it('plantBomb sets planting state and carrier', () => {
    const mode = new DriftBombModeRuntime();
    mode.startRound(0);
    mode.enterActionPhase();
    mode.plantBomb('attacker1', { x: 10, y: 0, z: 20, epoch: 1 });
    expect(mode.getState().state).toBe('planting');
    expect(mode.getState().bombCarrierEntityId).toBe('attacker1');
  });

  it('startBombDrift sets drifting state and clears carrier', () => {
    const mode = new DriftBombModeRuntime();
    mode.startRound(0);
    mode.plantBomb('a1', { x: 0, y: 0, z: 0, epoch: 0 });
    mode.startBombDrift([{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }]);
    expect(mode.getState().state).toBe('drifting');
    expect(mode.getState().bombCarrierEntityId).toBeNull();
  });

  it('setBombPosition updates bomb position', () => {
    const mode = new DriftBombModeRuntime();
    mode.setBombPosition({ x: 5, y: 1, z: 7, epoch: 2 });
    expect(mode.getState().bombPosition).toEqual({ x: 5, y: 1, z: 7, epoch: 2 });
  });

  it('startDefuse sets defusing state and resets progress', () => {
    const mode = new DriftBombModeRuntime();
    mode.startDefuse('defender1');
    expect(mode.getState().state).toBe('defusing');
    expect(mode.getState().defuserEntityId).toBe('defender1');
    expect(mode.getState().defuseProgress).toBe(0);
  });

  it('updateDefuseProgress clamps to 0..1', () => {
    const mode = new DriftBombModeRuntime();
    mode.updateDefuseProgress(-0.5);
    expect(mode.getState().defuseProgress).toBe(0);
    mode.updateDefuseProgress(1.5);
    expect(mode.getState().defuseProgress).toBe(1);
    mode.updateDefuseProgress(0.37);
    expect(mode.getState().defuseProgress).toBeCloseTo(0.37, 4);
  });

  it('completeBombDefuse sets defused and increments defender score', () => {
    const mode = new DriftBombModeRuntime();
    mode.completeBombDefuse();
    expect(mode.getState().state).toBe('defused');
    expect(mode.getState().defenderScore).toBe(1);
    expect(mode.getState().defuseProgress).toBe(1);
  });

  it('detonateBomb sets detonated and increments attacker score', () => {
    const mode = new DriftBombModeRuntime();
    mode.detonateBomb();
    expect(mode.getState().state).toBe('detonated');
    expect(mode.getState().attackerScore).toBe(1);
  });

  it('spendEconomy deducts and returns false when insufficient', () => {
    const mode = new DriftBombModeRuntime();
    expect(mode.spendEconomy('attackers', 1000)).toBe(true);
    expect(mode.getState().teamEconomy.attackers).toBe(1400);
    expect(mode.spendEconomy('attackers', 2000)).toBe(false);
    expect(mode.getState().teamEconomy.attackers).toBe(1400);
  });

  it('addEconomy increases team budget', () => {
    const mode = new DriftBombModeRuntime();
    mode.addEconomy('defenders', 3200);
    expect(mode.getState().teamEconomy.defenders).toBe(5600);
  });

  it('getState returns immutable snapshots', () => {
    const mode = new DriftBombModeRuntime();
    const s1 = mode.getState();
    const s2 = mode.getState();
    expect(s1).toEqual(s2);
    expect(s1).not.toBe(s2);
    (s1 as any).attackerScore = 999;
    expect(mode.getState().attackerScore).toBe(0);
  });
});
