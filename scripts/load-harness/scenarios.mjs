/**
 * THE SCENARIOS
 * =============
 *
 * Three named load profiles, one driver. The names are the ones `client/package.json`
 * already advertises (`test:stress:5knpc`, `test:stress:multiplayer`,
 * `test:stress:quick`), so the npm scripts keep working and start meaning something.
 *
 * THE SCALE IS A PARAMETER, NOT A CONSTANT
 * -----------------------------------------
 * Every number here is a DEFAULT, and every one of them is overridable on the command
 * line. The wave is running several workers on one host, and a load generator that
 * assumes it owns the box is a neighbour nobody wants. The defaults are deliberately
 * modest; the numbers that go into a capacity document are the ones from the scale
 * that was actually run, and the report prints that scale next to them.
 *
 * THE 5,000-NPC NAME, AND WHAT IT CAN ACTUALLY BE
 * -----------------------------------------------
 * `5knpc` names a load of five thousand NPCs. The server's frontier pack pool is
 * capped — `MAX_FRONTIER_PACK_ACTORS` sizes the slot allocator, the SoA arrays and
 * the snapshot path — so five thousand pack actors are not reachable on this build.
 *
 * Rather than quietly rename the scenario, the report states the request, the ceiling
 * the server reported, and the population it actually carried:
 *
 *     requestedNpcCount: 5000
 *     observedPackActors: 170
 *     packActorCeiling: 512
 *     npcTargetReached: false
 *
 * A scenario that reported 5000 because its NAME said 5000 would be the exact failure
 * this harness exists to prevent.
 */

/**
 * @typedef {{
 *   name: string,
 *   description: string,
 *   clients: number,
 *   seconds: number,
 *   map: string,
 *   mode: string,
 *   persistent: boolean,
 *   inputHz: number,
 *   requestedNpcCount: number|null,
 * }} LoadScenario
 */

/** @type {Record<string, LoadScenario>} */
export const SCENARIOS = {
  quick: {
    name: 'quick',
    description: 'A smoke run: a handful of players on the frontier, a short window. Proves the harness works end to end.',
    clients: 4,
    seconds: 10,
    map: 'aurelia_frontier',
    mode: 'aurelia_frontier',
    persistent: true,
    inputHz: 20,
    requestedNpcCount: null,
  },
  multiplayer: {
    name: 'multiplayer',
    description: 'The load profile for "how many players can one session hold": N players in one persistent frontier.',
    clients: 16,
    seconds: 30,
    map: 'aurelia_frontier',
    mode: 'aurelia_frontier',
    persistent: true,
    inputHz: 20,
    requestedNpcCount: null,
  },
  '5knpc': {
    name: '5knpc',
    description: 'The frontier at its mob ceiling, with players moving. The pack pool caps the NPC count; the report says what was actually reached.',
    clients: 8,
    seconds: 30,
    map: 'aurelia_frontier',
    mode: 'aurelia_frontier',
    persistent: true,
    inputHz: 20,
    requestedNpcCount: 5000,
  },
};

/**
 * The scenario names, in a stable order.
 *
 * @returns {string[]}
 */
export function listScenarioNames() {
  return Object.keys(SCENARIOS);
}

/**
 * Look a scenario up.
 *
 * @param {string|undefined|null} name
 * @returns {LoadScenario|null} null when there is no such scenario.
 */
export function resolveScenario(name) {
  if (typeof name !== 'string') return null;
  const key = name.trim().toLowerCase();
  return SCENARIOS[key] ?? null;
}

/**
 * Apply the command-line overrides to a scenario.
 *
 * Every override is validated: a negative client count or a zero-length window is a
 * mistake, and a mistake that silently becomes "one client for zero seconds" produces
 * a report of nothing at all — which reads like a measurement.
 *
 * @param {LoadScenario} scenario
 * @param {{clients?: number, seconds?: number, inputHz?: number, map?: string}} overrides
 * @returns {LoadScenario}
 */
export function applyOverrides(scenario, overrides = {}) {
  const next = { ...scenario };
  if (overrides.clients !== undefined) {
    if (!Number.isInteger(overrides.clients) || overrides.clients < 1) {
      throw new Error(`--clients must be a positive integer, got ${overrides.clients}`);
    }
    next.clients = overrides.clients;
  }
  if (overrides.seconds !== undefined) {
    if (!Number.isFinite(overrides.seconds) || overrides.seconds <= 0) {
      throw new Error(`--seconds must be a positive number, got ${overrides.seconds}`);
    }
    next.seconds = overrides.seconds;
  }
  if (overrides.inputHz !== undefined) {
    if (!Number.isFinite(overrides.inputHz) || overrides.inputHz <= 0) {
      throw new Error(`--input-hz must be a positive number, got ${overrides.inputHz}`);
    }
    next.inputHz = overrides.inputHz;
  }
  if (typeof overrides.map === 'string' && overrides.map.trim().length > 0) {
    next.map = overrides.map.trim();
  }
  return next;
}
