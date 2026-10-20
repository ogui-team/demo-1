/**
 * STARTING A SERVER TO MEASURE, AND STOPPING IT AGAIN
 * ====================================================
 *
 * The harness can ATTACH to a server that is already running, or SPAWN one of its own.
 * Spawning is what makes a measurement reproducible — the same command line produces the
 * same server on the same port — and it is what gives the harness the server's process
 * id, which is the only handle on the server's CPU and RSS.
 *
 * THE PORT
 * --------
 * The default is 8099, NOT 8080. The wave's lead runs the game dev server in the main
 * tree on 8080, and a load harness that connects to (or kills) somebody else's server is
 * a neighbour nobody wants. The port is a parameter everywhere, and the report prints
 * the one that was used.
 *
 * THE SERVER IS THE PROJECT'S OWN
 * -------------------------------
 * ts-node, the project's tsconfig, the project's `@shared/contracts` — the harness
 * measures the server this repository builds, not a stand-in. If the shared contracts
 * have not been built, the spawn fails with that as the reason, because a server
 * running against a stale `dist/` is a different program and every number it produced
 * would be a number about the wrong build.
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '..', '..');

/**
 * The default port for a harness-spawned server.
 *
 * 8099, deliberately not 8080: see the header.
 */
export const DEFAULT_HARNESS_PORT = 8099;

/**
 * Is the shared-contracts package built?
 *
 * @param {string} repoRoot
 * @returns {{built: boolean, entry: string}}
 */
export function sharedContractsState(repoRoot = REPO_ROOT) {
  const entry = path.join(repoRoot, 'packages', 'shared-contracts', 'dist', 'index.js');
  return { built: existsSync(entry), entry };
}

/**
 * Start a server and wait until it answers.
 *
 * THE BUILT SERVER IS PREFERRED, AND THE REASON IS RSS
 * ---------------------------------------------------
 * ts-node type-checks the whole server at startup, and the compiler it loads stays in
 * the process: the ts-node server's resident set is measured at roughly 440 MiB,
 * almost all of it the TypeScript compiler, and NONE of it the thing a capacity
 * number is about. So the harness runs the BUILT server when `server/dist` exists,
 * and falls back to ts-node only when it does not — and it says which one it ran, so
 * nobody reads a compiler's memory as a server's memory.
 *
 * @param {{repoRoot?: string, port?: number, timeoutMs?: number, env?: Record<string, string>}} [options]
 * @returns {Promise<{pid: number, port: number, baseUrl: string, launchMode: 'built'|'ts-node', stop: () => Promise<void>, output: string[]}>}
 */
export async function spawnServer(options = {}) {
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const port = options.port ?? DEFAULT_HARNESS_PORT;
  const timeoutMs = options.timeoutMs ?? 90_000;

  const contracts = sharedContractsState(repoRoot);
  if (!contracts.built) {
    throw new Error(
      'the shared contracts are not built, so the server would run against a stale '
      + `dist/ and every number it produced would describe the wrong build.\n`
      + `  expected: ${contracts.entry}\n`
      + '  run: npm run dev:contracts',
    );
  }

  const serverDir = path.join(repoRoot, 'server');
  const builtEntry = path.join(serverDir, 'dist', 'server', 'src', 'index.js');
  const tsNodeBin = path.join(repoRoot, 'node_modules', 'ts-node', 'dist', 'bin.js');

  let launchMode = 'ts-node';
  let command;
  let args;
  let cwd;
  if (existsSync(builtEntry)) {
    launchMode = 'built';
    command = process.execPath;
    args = [builtEntry];
    cwd = serverDir;
  } else {
    if (!existsSync(tsNodeBin)) {
      throw new Error(`ts-node was not found at ${tsNodeBin}; run npm ci in the worktree first.`);
    }
    command = process.execPath;
    args = [tsNodeBin, '-r', 'tsconfig-paths/register', 'src/index.ts'];
    cwd = serverDir;
  }

  const child = spawn(command, args, {
    cwd,
    env: { ...process.env, PORT: String(port), ...(options.env ?? {}) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const output = [];
  const record = (chunk) => {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (line.trim().length > 0) output.push(line);
    }
  };
  child.stdout?.on('data', record);
  child.stderr?.on('data', record);

  let exited = false;
  child.on('exit', () => { exited = true; });

  const baseUrl = `http://127.0.0.1:${port}`;
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (exited) {
      throw new Error(
        `the server exited before it answered on port ${port}.\n`
        + output.slice(-20).map((line) => `  | ${line}`).join('\n'),
      );
    }
    try {
      const response = await fetch(`${baseUrl}/status`);
      if (response.ok) {
        return {
          pid: child.pid,
          port,
          baseUrl,
          launchMode,
          output,
          stop: async () => {
            if (exited) return;
            child.kill('SIGTERM');
            // Give the server its SIGTERM handler's chance to save the frontier worlds
            // and exit; then insist.
            const deadline = Date.now() + 15_000;
            while (!exited && Date.now() < deadline) {
              await new Promise((resolve) => setTimeout(resolve, 100));
            }
            if (!exited) child.kill('SIGKILL');
          },
        };
      }
    } catch {
      // Not up yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  child.kill('SIGKILL');
  throw new Error(
    `the server did not answer on port ${port} within ${timeoutMs}ms.\n`
    + output.slice(-20).map((line) => `  | ${line}`).join('\n'),
  );
}
