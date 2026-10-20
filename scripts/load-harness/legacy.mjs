/**
 * THE LEGACY FRONT DOOR
 * =====================
 *
 * `client/package.json` advertises three stress commands that point at
 * `scripts/stress-test.mjs`:
 *
 *     test:stress:5knpc        -> node ../scripts/stress-test.mjs --test 5knpc
 *     test:stress:multiplayer  -> node ../scripts/stress-test.mjs --test multiplayer
 *     test:stress:quick        -> node ../scripts/stress-test.mjs --quick
 *
 * They used to be three names for one fabricated result — the script slept for two
 * seconds and printed a pass rate that `Math.random()` had decided. They are now
 * three REAL load profiles, and this module is the map from the old flags to the new
 * ones.
 *
 * WHY THE MAP IS A SEPARATE MODULE
 * -------------------------------
 * `scripts/stress-test.mjs` RUNS the harness when it is imported, so a test cannot
 * import it without starting a load. The mapping is a pure function, and a pure
 * function belongs where it can be tested.
 */

/**
 * Map the legacy flags onto the harness's own.
 *
 * `--test <name>` names a scenario, and `--quick` is the one the npm script uses.
 * Everything else is passed through untouched, so the harness's flags work here too.
 *
 * @param {string[]} args
 * @returns {{harnessArgs: string[], error: string|null, inventoryOnly: boolean, scenario: string|null}}
 */
export function mapLegacyArgs(args) {
  const harnessArgs = [];
  let error = null;
  let inventoryOnly = false;
  let scenario = null;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--test') {
      const mode = args[index + 1];
      index += 1;
      if (mode === undefined) {
        error = '--test needs a mode: one of modes, quick, multiplayer, 5knpc';
        continue;
      }
      if (mode === 'modes') {
        inventoryOnly = true;
        continue;
      }
      scenario = mode;
      continue;
    }
    if (arg === '--quick') {
      scenario = 'quick';
      continue;
    }
    if (arg === '--allow') {
      // The legacy escape hatch: print the inventory and change nothing. It is kept
      // because a CI step may still pass it, and it must not silently become a run.
      inventoryOnly = true;
      continue;
    }
    harnessArgs.push(arg);
  }

  if (scenario !== null) harnessArgs.push('--scenario', scenario);
  return { harnessArgs, error, inventoryOnly, scenario };
}
