import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const HARNESS = path.join(REPO_ROOT, 'scripts', 'load-harness', 'index.mjs');
const STRESS = path.join(REPO_ROOT, 'scripts', 'stress-test.mjs');

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Run a node script and collect what it did.
 *
 * @param {string} script
 * @param {string[]} args
 * @param {number} [timeoutMs]
 * @returns {Promise<RunResult>}
 */
function run(script: string, args: string[], timeoutMs = 60_000): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [script, ...args],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code = error && typeof (error as { code?: number }).code === 'number'
          ? (error as { code?: number }).code ?? null
          : 0;
        resolve({ code, stdout, stderr });
      },
    );
  });
}

/**
 * THE EXIT CODE IS THE VERDICT
 * ============================
 *
 * The old `scripts/stress-test.mjs` slept for two seconds, printed a fabricated
 * 95% pass rate and exited 1. A harness that logs a failure and exits 0 has the same
 * defect in a new coat: the run LOOKS successful to whatever is watching the exit
 * code, and nobody reads the log.
 *
 * So these cases assert the exit code, and the report is what explains it:
 *
 *   0  the load ran and the verdict is ok
 *   1  the load did not happen, or the verdict failed
 *   2  the arguments were wrong
 */
describe('the load harness command line', () => {
  it('lists its scenarios and exits 0', async () => {
    const result = await run(HARNESS, ['--list']);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('multiplayer');
    expect(result.stdout).toContain('5knpc');
    expect(result.stdout).toContain('quick');
  });

  it('exits 2 on arguments it cannot use', async () => {
    const result = await run(HARNESS, ['--scenario', 'nonsense']);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('unknown scenario');
  });

  it('exits 2 when a scale would produce a report of nothing', async () => {
    const result = await run(HARNESS, ['--clients', '0']);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('positive integer');
  });

  it('exits 1 when the server is not there, and says why', async () => {
    // Port 1 is reserved and nothing listens on it, so the run cannot happen. The
    // exit code is the point: a run that did not happen must NOT look like a pass.
    const result = await run(HARNESS, ['--scenario', 'quick', '--clients', '1', '--seconds', '1', '--port', '1']);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain('FAILED');
  }, 120_000);

  it('serves the legacy inventory through the legacy front door', async () => {
    const result = await run(STRESS, ['--test', 'modes']);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('WHAT IS ACTUALLY RUNNABLE FROM A TERMINAL');
    expect(result.stdout).toContain('load harness');
  });

  it('exits 2 when the legacy --test has no mode', async () => {
    const result = await run(STRESS, ['--test']);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('needs a mode');
  });
});
