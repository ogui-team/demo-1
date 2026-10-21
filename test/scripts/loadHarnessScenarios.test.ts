import { describe, expect, it } from 'vitest';

import { cli, legacy, scenarios } from './loadHarnessApi';

/**
 * A scenario that EXISTS, or the test fails with a message that says which.
 *
 * `resolveScenario` answers `LoadScenario | null` because "no such scenario"
 * is a real answer. Every call site here wants the scenario to exist, so the
 * absence is a test bug — and a bare `!` would hide the difference between
 * "the scenario is missing" and "the scenario is null".
 */
type Scenario = NonNullable<ReturnType<typeof scenarios.resolveScenario>>;

function requireScenario(name: Parameters<typeof scenarios.resolveScenario>[0]): Scenario {
  const found = scenarios.resolveScenario(name);
  if (!found) {
    throw new Error(`scenario '${name}' should exist`);
  }
  return found;
}

/**
 * THE SCENARIOS, AND THE LEGACY NAMES THAT POINT AT THEM
 * ========================================================
 *
 * `client/package.json` advertises three stress commands:
 *
 *     test:stress:5knpc        -> node ../scripts/stress-test.mjs --test 5knpc
 *     test:stress:multiplayer  -> node ../scripts/stress-test.mjs --test multiplayer
 *     test:stress:quick        -> node ../scripts/stress-test.mjs --quick
 *
 * They used to be three names for one fabricated result. They are now three REAL load
 * profiles, and the mapping from the old flags to the new ones is pinned here — a
 * legacy name that silently stopped selecting a scenario would leave an npm script
 * running the wrong load without saying so.
 *
 * The `5knpc` name is the delicate one. The server's frontier pack pool is capped, so
 * five thousand pack actors are NOT reachable, and the scenario has to say what it
 * asked for and what was reached — never quietly report five thousand.
 */
describe('load harness scenarios', () => {
  describe('the scenario table', () => {
    it('has a scenario for every name the npm scripts use', () => {
      for (const name of ['5knpc', 'multiplayer', 'quick']) {
        expect(scenarios.resolveScenario(name)).not.toBeNull();
      }
    });

    it('resolves a scenario case-insensitively', () => {
      expect(scenarios.resolveScenario('MULTIPLAYER')?.name).toBe('multiplayer');
    });

    it('returns null for a name that is not a scenario', () => {
      expect(scenarios.resolveScenario('wat')).toBeNull();
      expect(scenarios.resolveScenario(undefined)).toBeNull();
    });

    it('gives every scenario a scale, a map and an input rate', () => {
      for (const name of scenarios.listScenarioNames()) {
        const scenario = scenarios.resolveScenario(name);
        expect(scenario).not.toBeNull();
        expect(scenario?.clients).toBeGreaterThan(0);
        expect(scenario?.seconds).toBeGreaterThan(0);
        expect(scenario?.inputHz).toBeGreaterThan(0);
        expect(scenario?.map).toBeTruthy();
        expect(scenario?.mode).toBeTruthy();
      }
    });

    it('asks for 5,000 NPCs in the 5knpc scenario and says so in the description', () => {
      const scenario = scenarios.resolveScenario('5knpc');
      expect(scenario?.requestedNpcCount).toBe(5000);
      expect(scenario?.description.toLowerCase()).toContain('ceiling');
    });

    it('asks for no NPC count in the scenarios that do not care about one', () => {
      expect(scenarios.resolveScenario('quick')?.requestedNpcCount).toBeNull();
      expect(scenarios.resolveScenario('multiplayer')?.requestedNpcCount).toBeNull();
    });
  });

  describe('applyOverrides', () => {
    it('applies a client count, a window and a map', () => {
      const base = requireScenario('quick');
      const next = scenarios.applyOverrides(base, { clients: 32, seconds: 90, map: 'map_default' });
      expect(next.clients).toBe(32);
      expect(next.seconds).toBe(90);
      expect(next.map).toBe('map_default');
    });

    it('REJECTS a scale that would produce a report of nothing', () => {
      const base = requireScenario('quick');
      expect(() => scenarios.applyOverrides(base, { clients: 0 })).toThrow(/positive integer/);
      expect(() => scenarios.applyOverrides(base, { seconds: 0 })).toThrow(/positive number/);
      expect(() => scenarios.applyOverrides(base, { clients: 1.5 })).toThrow(/positive integer/);
    });
  });

  describe('the legacy flags', () => {
    it('maps --test 5knpc onto the 5knpc scenario', () => {
      const mapped = legacy.mapLegacyArgs(['--test', '5knpc']);
      expect(mapped.scenario).toBe('5knpc');
      expect(mapped.harnessArgs).toContain('--scenario');
      expect(mapped.harnessArgs).toContain('5knpc');
    });

    it('maps --test multiplayer onto the multiplayer scenario', () => {
      expect(legacy.mapLegacyArgs(['--test', 'multiplayer']).scenario).toBe('multiplayer');
    });

    it('maps --quick onto the quick scenario', () => {
      expect(legacy.mapLegacyArgs(['--quick']).scenario).toBe('quick');
    });

    it('maps --test modes onto the inventory, not onto a run', () => {
      const mapped = legacy.mapLegacyArgs(['--test', 'modes']);
      expect(mapped.inventoryOnly).toBe(true);
      expect(mapped.scenario).toBeNull();
    });

    it('keeps --allow as the inventory, so it cannot silently become a load', () => {
      const mapped = legacy.mapLegacyArgs(['--allow']);
      expect(mapped.inventoryOnly).toBe(true);
      expect(mapped.harnessArgs).not.toContain('--scenario');
    });

    it('passes the harness\'s own flags through untouched', () => {
      const mapped = legacy.mapLegacyArgs(['--test', 'quick', '--clients', '8', '--seconds', '12']);
      expect(mapped.harnessArgs).toContain('--clients');
      expect(mapped.harnessArgs).toContain('8');
      expect(mapped.harnessArgs).toContain('--seconds');
      expect(mapped.harnessArgs).toContain('12');
    });

    it('reports a --test with no mode instead of guessing one', () => {
      expect(legacy.mapLegacyArgs(['--test']).error).toMatch(/needs a mode/);
    });
  });

  describe('the argument parser', () => {
    it('defaults to the quick scenario and the harness port', () => {
      const { values, error } = cli.parseHarnessArgs([]);
      expect(error).toBeNull();
      expect(values?.scenario).toBe('quick');
      expect(Number(values?.port)).toBeGreaterThan(1024);
    });

    it('refuses a scenario it does not know, and says which ones it knows', () => {
      const built = cli.buildRunOptions({ scenario: 'nonsense', port: '8099' });
      expect(built.error).toMatch(/unknown scenario/);
      expect(built.error).toContain('multiplayer');
    });

    it('refuses a port that is not a port', () => {
      const built = cli.buildRunOptions({ scenario: 'quick', port: 'http' });
      expect(built.error).toMatch(/TCP port/);
    });

    it('refuses a client count of zero rather than running a load of nobody', () => {
      const built = cli.buildRunOptions({ scenario: 'quick', port: '8099', clients: '0' });
      expect(built.error).toMatch(/positive integer/);
    });
  });
});
