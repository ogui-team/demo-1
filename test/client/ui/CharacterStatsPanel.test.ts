// @vitest-environment happy-dom
//
// DOM-touching suite marker, for the same empirical reason every other panel
// suite carries it (see SettingsPanel.test.ts).

/**
 * The character stats screen — server truth shown, spends authoritative.
 *
 * WHAT THIS GUARDS
 * ----------------
 * 1. The sheet renders the SERVER's record: name, level, primaries, the spend
 *    balance from `attributePointsUnspent`. It never touches localStorage for
 *    a played character — the browser sheet is stale the moment any spend
 *    lands, and a panel that read it would roll the sheet back on screen.
 * 2. A spend POSTs and re-renders FROM THE RESPONSE. No optimistic apply: the
 *    revert branch needs nothing to restore because nothing changed until the
 *    server said so.
 * 3. A refusal is shown verbatim (200-with-reason), the same error culture as
 *    the skill tree.
 * 4. The C key toggles through the player's BINDING (KeybindingStore), Escape
 *    closes, and the 1 s live heart is torn down with the panel — no timers
 *    left behind.
 *
 * MUTATION-CHECKED: rendering from localStorage instead of the fetch fails the
 * server-truth test; an optimistic local apply before the POST fails the
 * authoritative-response test; dropping the heartbeat's stop fails the
 * teardown test.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FRONTIER_ARCHETYPES } from '@shared/contracts';

import { CharacterStatsPanel, type CharacterStatsPanelDeps } from '@engine/4-runtime/ui/CharacterStatsPanel';
import type { SprintStaminaGate } from '@engine/2-systems/gameplay/systems/progression/CharacterStats';
import { DEFAULT_ATTRIBUTES } from '@engine/2-systems/gameplay/systems/gas/CombatTypes';

const VANGUARD_NAME = 'Kaelis';
const ENTRY_ID = 'chr_test_0001';

interface FixtureRecord extends Record<string, unknown> {
  characterId: string;
  name: string;
  archetypeId: string;
  allocation: { strength: number; dexterity: number; vitality: number; energy: number };
  hardcore: boolean;
  jobId: string;
  gender: string;
  createdAt: number;
  playedAt: number | null;
  level: number;
  exp: number;
  skillCredits: number;
  skills: Record<string, number>;
}

function record(overrides: Partial<FixtureRecord> = {}): FixtureRecord {
  const base = FRONTIER_ARCHETYPES.vanguard.baseAllocation;
  return {
    characterId: ENTRY_ID,
    name: VANGUARD_NAME,
    archetypeId: 'vanguard',
    allocation: { ...base },
    hardcore: false,
    jobId: 'neutral',
    gender: 'neutral',
    createdAt: 0,
    playedAt: 1_000,
    level: 3,
    exp: 120,
    skillCredits: 2,
    skills: {},
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (key: string) => (key.toLowerCase() === 'content-type' ? 'application/json' : null) },
    json: async () => body,
  } as unknown as Response;
}

function makeGate(current = 20, blocked = false): SprintStaminaGate & { max: number; setCurrent(value: number): void } {
  return {
    current,
    max: 106,
    update: vi.fn(),
    setVitality: vi.fn(),
    isSprintBlocked: () => blocked,
    setCurrent(value: number) {
      (this as { current: number }).current = value;
    },
  };
}

function makeSnapshot() {
  return {
    ...DEFAULT_ATTRIBUTES,
    Health: 214,
    MaxHealth: 320,
    Mana: 40,
    MaxMana: 50,
    DamageMultiplier: 1.4,
    AttackSpeed: 1.1,
    CritChance: 0.12,
    CritDamage: 1.9,
    Armor: 33,
    Resistance: 0.15,
    FireResistance: 0.3,
    LightningResistance: 0.1,
    IceResistance: 0.2,
    PoisonResistance: 0.05,
  };
}

function makeDeps(overrides: Partial<CharacterStatsPanelDeps> = {}): { deps: CharacterStatsPanelDeps; gate: ReturnType<typeof makeGate> } {
  const gate = makeGate();
  const container = {
    snapshot: () => makeSnapshot(),
  };
  const deps: CharacterStatsPanelDeps = {
    getHttpUrl: () => 'https://game.test',
    getAttributeStore: () => ({ ensure: () => container }) as unknown as CharacterStatsPanelDeps['getAttributeStore'] extends () => infer T ? T : never,
    getLocalPlayerId: () => 'player_1',
    getStaminaGate: () => gate,
    getEquippedWeaponKey: () => 'shortsword',
    ...overrides,
  };
  return { deps, gate };
}

function panelText(root: HTMLElement): string {
  return root.textContent ?? '';
}

function currentPanelRoot(): HTMLElement | null {
  const panels = Array.from(document.body.querySelectorAll(':scope > div'))
    .filter((el) => (el.textContent ?? '').includes('CHARACTER'));
  return panels.length > 0 ? panels[panels.length - 1] as HTMLElement : null;
}

describe('CharacterStatsPanel', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    document.body.innerHTML = '';
    window.localStorage.clear();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('renders the server record — name, level, primaries, and the live pools', async () => {
    const base = FRONTIER_ARCHETYPES.vanguard.baseAllocation;
    fetchMock.mockResolvedValue(jsonResponse({ characters: [record()] }));
    const { deps, gate } = makeDeps();

    const panel = new CharacterStatsPanel(deps);
    await panel.refresh();

    const text = panelText(currentPanelRoot()!);
    // Server truth, not the local sheet: name, level, archetype labels.
    expect(text).toContain(VANGUARD_NAME);
    expect(text).toContain('Level 3');
    expect(text).toContain('Vanguard');
    // The primary column carries the server allocation numbers.
    expect(text).toContain(String(base.strength));
    // XP line reads the record.
    expect(text).toContain('next level at');
    // Live pools from the GAS snapshot.
    expect(text).toContain('214 / 320');
    expect(text).toContain('40 / 50');
    // Stamina from the INSTALLED gate — the pool the sprint intent drains.
    expect(text).toContain('20 / 106');
    // Attack line from the held weapon scaled by the GAS multiplier. The
    // numbers are read from the REAL WEAPON_PRESETS entry — short scales the
    // authored damage by the sheet's DamageMultiplier (1.4).
    expect(text).toContain('Shortsword');
    expect(text).toContain('34 × 1.40');
    // Defense lines from the GAS snapshot.
    expect(text).toContain('33');
    expect(text).toContain('30.0%'); // FireResistance*100
    expect(gate.isSprintBlocked).toBeDefined();
  });

  it('offers exactly the unspent points the level budget says, and disables at zero', async () => {
    // Level 3 with a transfer-only creation sheet (base total, 15 + 10 earned
    // unspent): buttons live.
    fetchMock.mockResolvedValue(jsonResponse({ characters: [record()] }));
    const live = new CharacterStatsPanel(makeDeps().deps);
    await live.refresh();
    const enabled = currentPanelRoot()!.querySelectorAll<HTMLButtonElement>('button[title*="Spend one point"]');
    expect(enabled.length).toBe(4);
    for (const button of enabled) expect(button.disabled).toBe(false);

    // Level 1 with an autoFill sheet (base + all 15 free): nothing to spend.
    document.body.innerHTML = '';
    const base = FRONTIER_ARCHETYPES.vanguard.baseAllocation;
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse({
      characters: [record({
        level: 1,
        exp: 0,
        allocation: { ...base, strength: base.strength + 15 },
      })],
    }));
    const spent = new CharacterStatsPanel(makeDeps().deps);
    await spent.refresh();
    const disabled = currentPanelRoot()!.querySelectorAll<HTMLButtonElement>('button[title*="Spend one point"]');
    expect(disabled.length).toBe(4);
    for (const button of disabled) expect(button.disabled).toBe(true);
  });

  it('a spend POSTs and re-renders from the RESPONSE — no optimistic apply', async () => {
    const base = FRONTIER_ARCHETYPES.vanguard.baseAllocation;
    const updated = record({ allocation: { ...base, strength: base.strength + 1 } });
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ characters: [record()] }))
      .mockResolvedValueOnce(jsonResponse({ ok: true, character: updated, pointsRemaining: 24 }));

    const panel = new CharacterStatsPanel(makeDeps().deps);
    await panel.refresh();
    fetchMock.mockClear();

    const plus = currentPanelRoot()!.querySelector<HTMLButtonElement>('button[title="Spend one point on Strength"]')!;
    expect(plus.disabled).toBe(false);
    plus.click();
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toContain(`/auth/characters/${ENTRY_ID}/attributes`);
      expect(init.method).toBe('POST');
      expect(JSON.parse(init.body as string)).toEqual({ stat: 'strength' });
    });

    // The response drove the re-render: the sheet shows the SPENT value, which
    // equals base + 1 — a value the browser sheet (base) does not hold.
    await vi.waitFor(() => {
      expect(panelText(currentPanelRoot()!)).toContain(String(base.strength + 1));
    });
  });

  it('shows a refusal verbatim and leaves the sheet unspent', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ characters: [record()] }))
      .mockResolvedValueOnce(jsonResponse({ ok: false, refused: 'No attribute points to spend.' }));

    const panel = new CharacterStatsPanel(makeDeps().deps);
    await panel.refresh();
    const plus = currentPanelRoot()!.querySelector<HTMLButtonElement>('button[title="Spend one point on Strength"]')!;
    plus.click();
    await vi.waitFor(() => {
      expect(panelText(currentPanelRoot()!)).toContain('No attribute points to spend.');
    });
    // And the sheet still carries the UNSPENT allocation.
    expect(panelText(currentPanelRoot()!)).toContain(String(FRONTIER_ARCHETYPES.vanguard.baseAllocation.strength));
  });

  it('the C binding toggles the sheet and Escape closes it', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ characters: [record()] }));
    const panel = new CharacterStatsPanel(makeDeps().deps);

    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyC', key: 'c', bubbles: true, cancelable: true }));
    expect(panel.isOpen).toBe(true);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(panel.isOpen).toBe(false);

    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyC', key: 'c', bubbles: true, cancelable: true }));
    expect(panel.isOpen).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyC', key: 'c', bubbles: true, cancelable: true }));
    expect(panel.isOpen).toBe(false);
  });

  it('the live heart ticks while open and not one tick after close', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ characters: [record()] }));
    const intervalCbs: Array<(ev?: unknown) => void> = [];
    const realInterval = window.setInterval.bind(window);
    const intervalSpy = vi.spyOn(window, 'setInterval').mockImplementation(
      ((handler: (ev?: unknown) => void, timeout: number) => {
        intervalCbs.push(handler);
        return realInterval(handler, timeout);
      }) as typeof window.setInterval,
    );
    const clearIntervalSpy = vi.spyOn(window, 'clearInterval');

    const { deps, gate } = makeDeps();
    const panel = new CharacterStatsPanel(deps);
    await panel.refresh();
    // Construction installs exactly one heart; a REBUILD (spend) must not stack a second.
    expect(intervalCbs.length).toBe(1);

    // Mutate the pool between ticks: while open, the next tick's re-render
    // shows the new value; after close, the same mutation does nothing.
    gate.setCurrent(7);
    expect(intervalCbs.length).toBeGreaterThan(0);
    intervalCbs[0]!();
    expect(panelText(currentPanelRoot()!)).toContain('7 / 106');

    panel.close();
    gate.setCurrent(50);
    for (const cb of intervalCbs) cb();
    expect(panelText(currentPanelRoot()!)).toContain('7 / 106');
    expect(panelText(currentPanelRoot()!)).not.toContain('50 / 106');
    expect(clearIntervalSpy).toHaveBeenCalled();

    panel.destroy();
    intervalSpy.mockRestore();
    clearIntervalSpy.mockRestore();
  });

  it('an offline sheet says why instead of showing empty numbers', async () => {
    const { deps } = makeDeps({ getHttpUrl: () => null });
    const panel = new CharacterStatsPanel(deps);
    await panel.refresh();
    const text = panelText(currentPanelRoot()!);
    expect(text).toContain('No server connection');
    // And no primary row pretends to be a real number.
    expect(text).not.toContain('Unspent');
  });
});
