// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RunSummaryHUD } from '../../../../client/src/4-runtime/ui/RunSummaryHUD';
import type { DungeonRunSummaryEvent } from '@shared/contracts';

const summary: DungeonRunSummaryEvent = {
  type: 'DUNGEON_RUN_SUMMARY',
  dungeonId: 'sunwell_catacombs',
  modifier: 'ELITE_SURGE',
  clearTimeMs: 372_000,
  rank: 'A',
  isServerRecord: true,
  previousBestMs: 410_000,
  goldBonus: 875,
  players: [
    { playerId: 'a', name: 'Alice', kills: 12, damageDealt: 4000, damageTaken: 900, revives: 1, deaths: 0, mvp: true },
    { playerId: 'b', name: 'Bob', kills: 3, damageDealt: 900, damageTaken: 1400, revives: 0, deaths: 1, mvp: false },
  ],
};

describe('RunSummaryHUD', () => {
  const onExitToGate = vi.fn();
  let hud: RunSummaryHUD;

  beforeEach(() => {
    vi.useFakeTimers();
    hud = new RunSummaryHUD({ onExitToGate });
  });

  afterEach(() => {
    hud.dispose();
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('renders rank, time, record banner and the scoreboard', () => {
    hud.show(summary);
    const text = document.body.innerText;
    expect(text).toContain('ELITE SURGE');
    expect(text).toContain('A');
    expect(text).toContain('06:12');
    expect(text).toContain('New Server Record!');
    expect(text).toContain('Alice');
    expect(text).toContain('Bob');
  });

  it('exit button fires the gate callback once and hides', () => {
    hud.show(summary);
    const buttons = [...document.querySelectorAll('button')];
    const exit = buttons.find((b) => b.textContent === 'Exit to Gate');
    expect(exit).toBeDefined();
    exit!.click();
    expect(onExitToGate).toHaveBeenCalledWith('sunwell_catacombs');
    expect(document.body.innerText).not.toContain('DUNGEON CLEARED');
  });

  it('auto-hides after 15 seconds', () => {
    hud.show(summary);
    expect(document.body.innerText).toContain('DUNGEON CLEARED');
    vi.advanceTimersByTime(15_000);
    expect(document.body.innerText).not.toContain('DUNGEON CLEARED');
  });
});
