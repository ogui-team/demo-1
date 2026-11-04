// File: test/deploy/deployHarness.ts
//
// THE HARNESS FOR THE SHELL DEPLOY GUARDS
// =======================================
// A shell script's failure mode is its EXIT CODE and the error it swallowed.
// There is no type checker and no compiler, so the only way to guard one is to
// RUN it and look at what came back.
//
// Every guard in `test/deploy/` therefore runs the real script, against a
// workspace of stubs: a fake `rsync` that copies (or fails to), a fake
// `systemctl` that succeeds (or fails to), a fake `curl` that serves a
// directory (or does not), and a fake `ssh` for the remote path. The stubs
// are on PATH, so the script finds them the same way it finds the real ones.
//
// WHAT THIS HARNESS DELIBERATELY DOES NOT DO
// --------------------------------------------
// It does not mock the script's internals. The script is a shell file; there
// is nothing to mock. It runs, with arguments, in a directory, and the
// assertions are on the exit code and the output. That is the whole contract
// of a shell script, so that is what is tested.

import { spawn } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

export const REPO_ROOT = path.resolve(__dirname, '..', '..')
export const DEPLOY_DIR = path.join(REPO_ROOT, 'deploy')
export const DEPLOY_SCRIPT = path.join(DEPLOY_DIR, 'deploy.sh')
export const BACKUP_SCRIPT = path.join(DEPLOY_DIR, 'backup.sh')
export const UNIT_FILE = path.join(DEPLOY_DIR, 'game-server.service')
export const CADDYFILE = path.join(DEPLOY_DIR, 'Caddyfile')
export const JOURNALD_FILE = path.join(DEPLOY_DIR, 'journald-game-server.conf')

/**
 * How long a shell guard may take.
 *
 * The guards spawn real processes, and a process spawn costs a fork and an
 * exec. On a loaded machine that is seconds rather than milliseconds, and
 * vitest's own 30 s default is not enough for a deploy that runs a backup
 * (which is itself a dozen processes). This is deliberately generous: the
 * alternative is a timeout that says "the machine was busy" in the same
 * place a real failure would say, and a guard that cries wolf gets ignored.
 */
export const SHELL_TEST_TIMEOUT = 300_000

/** The marker the deploy prints when, and only when, everything succeeded. */
export const SUCCESS_MARKER = 'DEPLOY_OK'

/**
 * The POSIX shell the deploy scripts need.
 *
 * Returns null when there is none, which is a SKIP and not a pass: the guards
 * that use it say so in their name, and the suite reports the skip rather
 * than pretending to have checked something.
 */
export function findBash(): string | null {
  const candidates: string[] = []
  if (process.env.DEPLOY_TEST_BASH) candidates.push(process.env.DEPLOY_TEST_BASH)
  if (process.platform === 'win32') {
    candidates.push('C:\\Program Files\\Git\\bin\\bash.exe')
    candidates.push('C:\\Program Files\\Git\\usr\\bin\\bash.exe')
  } else {
    candidates.push('/bin/bash')
    candidates.push('/usr/bin/bash')
  }
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate
  }
  return null
}

/** A temp root under the pre-approved temp directory. */
function tempRoot(): string {
  const base = path.join(os.tmpdir(), 'kilo')
  fs.mkdirSync(base, { recursive: true })
  return fs.mkdtempSync(path.join(base, 'deploy-test-'))
}

/**
 * A path the SHELL can use.
 *
 * The deploy scripts are POSIX shell scripts and they are guarded on Windows
 * through Git Bash, where `C:\Users\...` is not a path the shell's tools
 * agree on: `tar` reads the colon as a REMOTE ARCHIVE SPECIFIER and tries
 * to reach a host called "C", and a glob like `"/opt/game-server"/*` never
 * matches a backslash-separated subject. So every path that crosses into the
 * shell is converted to the form the shell uses, and the assertions keep
 * using the native form.
 */
export function toShellPath(target: string): string {
  if (process.platform !== 'win32') return target
  const normalized = target.replace(/\\/g, '/')
  const drive = /^([A-Za-z]):\/(.*)$/.exec(normalized)
  if (!drive) return normalized
  return `/${drive[1].toLowerCase()}/${drive[2]}`
}

/** A fresh temp directory, for the guards that do not need a whole workspace. */
export function makeTempDir(): string {
  return tempRoot()
}

/**
 * Run an arbitrary shell command with the workspace's stub PATH.
 *
 * Used by the guards that verify an artifact INDEPENDENTLY of the script
 * that produced it — a checksum re-read by something that did not write it.
 */
export function runBashCommand(
  workspace: DeployWorkspace,
  command: string,
  extraEnv: Record<string, string> = {},
  timeoutMs = 60_000,
): Promise<ShellResult> {
  return runShell('-c', [command], workspace, extraEnv, timeoutMs)
}

function writeFile(file: string, contents: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, contents, 'utf8')
  return file
}

// ── The stubs ─────────────────────────────────────────────────────────────────
// Each one is a real executable with a real shebang, because the script
// invokes them BY NAME — that is what makes "a fake rsync on PATH" a real
// test rather than a mock of the script's own code.

/**
 * A fake `rsync` that actually copies, because the deploy asserts that the
 * files landed — a stub that did nothing would make the release check fail
 * for the wrong reason and hide the real failures.
 */
const RSYNC_STUB = `#!/bin/sh
# Fake rsync: copies source to destination, and can be told to fail.
src=""
dst=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -e) shift 2 ;;
    -*) shift ;;
    *) if [ -z "$src" ]; then src="$1"; else dst="$1"; fi; shift ;;
  esac
done
echo "rsync $src -> $dst" >> "$STUB_LOG"
code="\${FAKE_RSYNC_CODE:-0}"
# FAKE_RSYNC_FAIL_MATCH makes ONE copy fail and the others succeed, so a
# guard can pin WHICH copy failed instead of merely "some copy failed".
if [ -n "\${FAKE_RSYNC_FAIL_MATCH:-}" ]; then
  case "$src" in
    *"\${FAKE_RSYNC_FAIL_MATCH}"*) ;;
    *) code=0 ;;
  esac
fi
if [ "$code" != "0" ]; then exit "$code"; fi
[ -n "$src" ] && [ -n "$dst" ] || exit 1
case "$dst" in
  *:/*) dst="\${dst#*:}" ;;
esac
if [ -d "$src" ]; then
  mkdir -p "$dst" || exit 23
  cp -R "$src/." "$dst/" || exit 23
else
  mkdir -p "\$(dirname "$dst")" || exit 23
  cp "$src" "$dst" || exit 23
fi
exit 0
`

const SYSTEMCTL_STUB = `#!/bin/sh
echo "systemctl $*" >> "$STUB_LOG"
code="\${FAKE_SYSTEMCTL_CODE:-0}"
[ "$code" = "0" ] || exit "$code"
exit 0
`

const NPM_STUB = `#!/bin/sh
echo "npm $*" >> "$STUB_LOG"
code="\${FAKE_NPM_CODE:-0}"
[ "$code" = "0" ] || exit "$code"
prefix=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --prefix) prefix="$2"; shift 2 ;;
    *) shift ;;
  esac
done
[ -n "$prefix" ] || exit 2
if [ "\${FAKE_NPM_OMIT_NATIVE:-0}" = "1" ]; then exit 0; fi
mkdir -p "$prefix/node_modules/better-sqlite3/build/Release" || exit 1
printf 'native-addon-fixture\\n' > "$prefix/node_modules/better-sqlite3/build/Release/better_sqlite3.node"
`

const SSH_STUB = `#!/bin/sh
echo "ssh $*" >> "$STUB_LOG"
code="\${FAKE_SSH_CODE:-0}"
[ "$code" = "0" ] || exit "$code"
exit 0
`

/**
 * A fake `curl`.
 *
 * `-o <file>` means "throw the body away" — that is the health probe, and it
 * answers with the exit code alone. Without `-o` the body goes to stdout:
 * that is the bundle verification, and it serves a FILE out of SERVED_DIR.
 * A file that is not there is a 404 (curl exits 22), which is exactly what
 * the stale-Caddy-root bug looked like from the outside.
 */
const CURL_STUB = `#!/bin/sh
out=""
url=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
[ -n "$url" ] || exit 2
rest="\${url#*://}"
path_only="\${rest#*/}"
if [ "$path_only" = "$rest" ]; then path_only="/"; fi
if [ -n "$out" ]; then
  code="\${FAKE_HEALTH_CODE:-0}"
  [ "$code" = "0" ] || exit "$code"
  exit 0
fi
file="$SERVED_DIR/$path_only"
[ -f "$file" ] || exit 22
cat "$file"
`

/** The stub directory, relative to the working directory the shell runs in. */
const STUB_BIN_RELATIVE = './bin'

export interface DeployWorkspace {
  root: string
  binDir: string
  repoDir: string
  releaseDir: string
  dataDir: string
  chatDir: string
  backupDir: string
  servedDir: string
  logFile: string
  /** The save that must survive every deploy. */
  saveFile: string
}

export const BUNDLE_NAME = 'bootloader.abc123.js'
export const BUNDLE_CONTENTS = 'console.log("the client bundle");\n'
export const INDEX_CONTENTS = '<!doctype html><title>the shell</title>\n'

/**
 * A workspace that looks like a box: a build output, a release directory, a
 * data directory with a save in it, a chat directory, and a "served" tree
 * that the fake curl answers from.
 */
export function createWorkspace(options: { withSave?: boolean } = {}): DeployWorkspace {
  const root = tempRoot()
  const binDir = path.join(root, 'bin')
  const repoDir = path.join(root, 'repo')
  const releaseDir = path.join(root, 'opt', 'game-server')
  const dataDir = path.join(root, 'var', 'lib', 'game-server')
  const chatDir = path.join(root, 'data')
  const backupDir = path.join(root, 'backups')
  const servedDir = path.join(root, 'served')
  const logFile = path.join(root, 'stub.log')

  writeFile(path.join(binDir, 'rsync'), RSYNC_STUB)
  writeFile(path.join(binDir, 'systemctl'), SYSTEMCTL_STUB)
  writeFile(path.join(binDir, 'npm'), NPM_STUB)
  writeFile(path.join(binDir, 'ssh'), SSH_STUB)
  writeFile(path.join(binDir, 'curl'), CURL_STUB)
  fs.writeFileSync(logFile, '', 'utf8')

  // The build output, exactly the shape the deploy ships.
  writeFile(path.join(repoDir, 'server', 'dist-bundle', 'server.js'), '// the server bundle\n')
  writeFile(path.join(repoDir, 'server', 'src', 'prefabs', 'player_v1.json'), '{"id":"player_v1"}\n')
  writeFile(path.join(repoDir, 'client', 'dist', 'index.html'), INDEX_CONTENTS)
  writeFile(path.join(repoDir, 'client', 'dist', BUNDLE_NAME), BUNDLE_CONTENTS)
  writeFile(path.join(repoDir, 'client', 'src', 'assets', 'mapColliders.json'), '{"maps":{}}\n')
  writeFile(path.join(repoDir, 'deploy', 'compose.mqtt.yml'), 'services:\n  mosquitto: {}\n')
  writeFile(path.join(repoDir, 'deploy', 'mosquitto', 'mosquitto.conf'), 'allow_anonymous false\n')
  writeFile(path.join(repoDir, 'deploy', 'mosquitto', 'entrypoint.sh'), '#!/bin/sh\nexec mosquitto\n')

  // What the public URL serves. Identical to the build, so the verification
  // passes until a test makes it stale.
  writeFile(path.join(servedDir, 'index.html'), INDEX_CONTENTS)
  writeFile(path.join(servedDir, BUNDLE_NAME), BUNDLE_CONTENTS)

  fs.mkdirSync(dataDir, { recursive: true })
  fs.mkdirSync(chatDir, { recursive: true })
  fs.mkdirSync(backupDir, { recursive: true })
  const saveFile = path.join(dataDir, 'inventories', 'usr_1_inventory.json')
  if (options.withSave !== false) {
    writeFile(saveFile, '{"items":[]}\n')
  }
  writeFile(path.join(chatDir, 'chat_history.jsonl'), '{"text":"hello"}\n')

  return {
    root, binDir, repoDir, releaseDir, dataDir, chatDir, backupDir, servedDir, logFile, saveFile,
  }
}

export interface ShellResult {
  status: number
  stdout: string
  stderr: string
  output: string
}

function runShell(
  script: string,
  args: string[],
  workspace: DeployWorkspace,
  extraEnv: Record<string, string>,
  timeoutMs: number,
): Promise<ShellResult> {
  const bash = findBash()
  if (!bash) throw new Error('no POSIX shell available for the deploy guards')
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    STUB_LOG: toShellPath(workspace.logFile),
    SERVED_DIR: toShellPath(workspace.servedDir),
    DEPLOY_STUB_BIN: STUB_BIN_RELATIVE,
    FAKE_RSYNC_CODE: '0',
    FAKE_SYSTEMCTL_CODE: '0',
    FAKE_NPM_CODE: '0',
    FAKE_SSH_CODE: '0',
    FAKE_HEALTH_CODE: '0',
    ...extraEnv,
  }
  // The stub directory has to be FIRST in the PATH the shell sees. On
  // Windows the shell is Git Bash, and MSYS PREPENDS its own
  // (`/mingw64/bin:/usr/bin`) to whatever PATH it is given — so a stub
  // directory that was merely "first in the Windows PATH" lands third, and
  // the REAL `curl` wins. The PATH is therefore set INSIDE the shell, from a
  // path relative to the working directory, which is the one thing that
  // cannot be reordered behind MSYS's own entries.
  //
  // The spawn is ASYNCHRONOUS on purpose: `spawnSync` inside a vitest
  // worker blocks the worker's event loop, which is the same place the
  // test timeout is enforced — so a synchronous spawn cannot be timed out
  // and takes the whole suite down with it.
  return new Promise((resolve) => {
    const child = spawn(
      bash,
      ['-c', 'export PATH="$DEPLOY_STUB_BIN:$PATH"; exec bash "$0" "$@"', script, ...args],
      { cwd: workspace.root, env },
    )
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill()
      resolve({
        status: -1,
        stdout,
        stderr: `${stderr}\nHARNESS_TIMEOUT: the shell did not finish within ${timeoutMs}ms`,
        output: `${stdout}\n${stderr}`,
      })
    }, timeoutMs)
    child.stdout?.on('data', (chunk) => { stdout += String(chunk) })
    child.stderr?.on('data', (chunk) => { stderr += String(chunk) })
    child.on('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ status: -1, stdout, stderr: String(error), output: `${stdout}\n${error}` })
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ status: code ?? -1, stdout, stderr, output: `${stdout}\n${stderr}` })
    })
  })
}

/** The arguments every local deploy needs. */
export function localArgs(workspace: DeployWorkspace, extra: string[] = []): string[] {
  return [
    '--target', 'local',
    '--repo-root', toShellPath(workspace.repoDir),
    '--release-dir', toShellPath(workspace.releaseDir),
    '--data-dir', toShellPath(workspace.dataDir),
    '--chat-dir', toShellPath(workspace.chatDir),
    '--backup-dir', toShellPath(workspace.backupDir),
    '--public-url', 'http://served.local',
    '--health-url', 'http://served.local/status',
    // The production default is 60 s. The guards do not need to wait a
    // minute for a health check that is going to fail, and vitest's own
    // timeout is 30 s.
    '--health-timeout', '3',
    '--skip-build',
    ...extra,
  ]
}

/** Run `deploy/deploy.sh` against a workspace. */
export function runDeploy(
  workspace: DeployWorkspace,
  args: string[],
  extraEnv: Record<string, string> = {},
  timeoutMs = 240_000,
): Promise<ShellResult> {
  return runShell(DEPLOY_SCRIPT, args, workspace, extraEnv, timeoutMs)
}

/** Run `deploy/backup.sh` against a workspace. */
export function runBackup(
  workspace: DeployWorkspace,
  args: string[],
  extraEnv: Record<string, string> = {},
  timeoutMs = 240_000,
): Promise<ShellResult> {
  return runShell(BACKUP_SCRIPT, args, workspace, extraEnv, timeoutMs)
}

/** What the stubs were asked to do, in order. */
export function stubLog(workspace: DeployWorkspace): string[] {
  if (!fs.existsSync(workspace.logFile)) return []
  return fs
    .readFileSync(workspace.logFile, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}
