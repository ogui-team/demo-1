// File: test/deploy/DeployScript.test.ts
//
// THE DEPLOY SCRIPT, GUARDED
// ==========================
// A shell script's failure mode is the EXIT CODE and the error it swallowed.
// There is no compiler and no type checker, so the only way to guard one is
// to RUN it with arguments and look at what came back.
//
// The stubs on PATH are real executables: a fake `rsync` that copies (or
// fails to), a fake `systemctl` that succeeds (or fails to), a fake `curl`
// that serves a directory (or does not), and a fake `ssh` for the remote
// path. The script invokes them BY NAME, which is what makes this a test of
// the script rather than a mock of the script's own code.
//
// THE TWO RULES THESE CASES ENCODE
// ---------------------------------
//   · A SWALLOWED FAILURE IS INVISIBLE. Every failure case asserts the exit
//     code is non-zero AND that the success marker is absent. A deploy that
//     swallows rsync's failure and then prints DEPLOY_OK is the exact shape
//     this suite exists to reject.
//   · A STEP THAT DID NOT RUN MUST NOT LOOK LIKE IT RAN. Each failure case
//     also asserts what did NOT happen: no restart after a failed copy, no
//     restart of a release that is missing a file the server reads at boot.

import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'

import {
    SUCCESS_MARKER,
    createWorkspace,
    findBash,
    localArgs,
    runDeploy,
    stubLog,
    toShellPath,
  SHELL_TEST_TIMEOUT,
} from './deployHarness'

const bash = findBash()
const describeShell = bash ? describe : describe.skip

if (!bash) {
  // A skipped suite is not a passing suite. Say so where it will be seen.
  // eslint-disable-next-line no-console
  console.warn('[deploy] no POSIX shell found — the deploy script guards did not run')
}

describeShell('deploy/deploy.sh', () => {
  it('prints the usage and exits 0 for --help', async () => {
    const workspace = createWorkspace()
    const result = await runDeploy(workspace, ['--help'])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('--target')
    expect(result.stdout).toContain('--public-url')
    expect(result.stdout).not.toContain(SUCCESS_MARKER)
  }, SHELL_TEST_TIMEOUT)

  it('rejects an unknown argument with a non-zero exit and no success marker', async () => {
    const workspace = createWorkspace()
    const result = await runDeploy(workspace, localArgs(workspace, ['--releas-dir', '/tmp/x']))
    expect(result.status).not.toBe(0)
    expect(result.status).toBe(2)
    expect(result.stderr).toContain('unknown argument')
    expect(result.output).not.toContain(SUCCESS_MARKER)
  }, SHELL_TEST_TIMEOUT)

  it('refuses a remote target with no host, rather than guessing one', async () => {
    const workspace = createWorkspace()
    const result = await runDeploy(workspace, ['--target', 'remote'])
    expect(result.status).toBe(2)
    expect(result.stderr).toContain('--host')
    expect(result.output).not.toContain(SUCCESS_MARKER)
  }, SHELL_TEST_TIMEOUT)

  it('REFUSES to deploy when the data directory is inside the release directory', async () => {
    // THE SAVES. A deploy rsyncs over the release directory with --delete.
    // A data root inside it is a deploy that deletes every player's
    // inventory, and it deletes them silently.
    const workspace = createWorkspace()
    const nested = path.join(workspace.releaseDir, 'server', 'data')
    fs.mkdirSync(nested, { recursive: true })
    const result = await runDeploy(workspace, [
      '--target', 'local',
      '--repo-root', toShellPath(workspace.repoDir),
      '--release-dir', toShellPath(workspace.releaseDir),
      '--data-dir', toShellPath(nested),
      '--backup-dir', toShellPath(workspace.backupDir),
      '--public-url', 'http://served.local',
      '--health-url', 'http://served.local/status',
      '--skip-build',
    ])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('inside the release directory')
    expect(result.output).not.toContain(SUCCESS_MARKER)
    // And nothing was touched: no rsync, no restart, no backup.
    expect(stubLog(workspace)).toEqual([])
    expect(fs.readdirSync(workspace.backupDir)).toEqual([])
  }, SHELL_TEST_TIMEOUT)

  it('fails loudly when rsync fails, and does not restart the service', async () => {
    const workspace = createWorkspace()
    // ONLY the server-bundle copy fails, so the assertion can pin WHICH copy
    // failed. A stub that fails every copy would let a swallowed error on one
    // of them hide behind another copy's honest failure.
    const result = await runDeploy(workspace, localArgs(workspace), {
      FAKE_RSYNC_CODE: '23',
      FAKE_RSYNC_FAIL_MATCH: 'dist-bundle',
    })
    expect(result.status).not.toBe(0)
    expect(result.output).not.toContain(SUCCESS_MARKER)
    expect(result.stderr).toContain('DEPLOY_FAILED')
    // The failure must be REPORTED AS THE rsync failure, not merely noticed
    // downstream. A swallowed rsync ( `|| true` ) still ends in a non-zero
    // exit — the release check catches the missing files — so asserting only
    // on the exit code would pass against the swallowed copy and would
    // prove nothing about the swallowed error.
    expect(result.stderr).toContain('rsync failed for the server bundle')
    // The service must NOT be restarted onto a release that did not land.
    expect(stubLog(workspace).some((line) => line.startsWith('systemctl'))).toBe(false)
  }, SHELL_TEST_TIMEOUT)

  it('fails loudly when the service cannot be restarted', async () => {
    const workspace = createWorkspace()
    const result = await runDeploy(workspace, localArgs(workspace), { FAKE_SYSTEMCTL_CODE: '1' })
    expect(result.status).not.toBe(0)
    expect(result.output).not.toContain(SUCCESS_MARKER)
    expect(stubLog(workspace).some((line) => line.startsWith('systemctl'))).toBe(true)
  }, SHELL_TEST_TIMEOUT)

  it('does not restart when target-platform runtime dependency installation fails', async () => {
    const workspace = createWorkspace()
    const result = await runDeploy(workspace, localArgs(workspace), { FAKE_NPM_CODE: '1' })
    expect(result.status).not.toBe(0)
    expect(result.output).not.toContain(SUCCESS_MARKER)
    expect(result.stderr).toContain('could not install production server dependencies')
    expect(stubLog(workspace).some((line) => line.startsWith('systemctl'))).toBe(false)
  }, SHELL_TEST_TIMEOUT)

  it('refuses to restart when npm succeeds without producing the SQLite native addon', async () => {
    const workspace = createWorkspace()
    const result = await runDeploy(workspace, localArgs(workspace), { FAKE_NPM_OMIT_NATIVE: '1' })
    expect(result.status).not.toBe(0)
    expect(result.output).not.toContain(SUCCESS_MARKER)
    expect(result.stderr).toContain('better_sqlite3.node')
    expect(stubLog(workspace).some((line) => line.startsWith('systemctl'))).toBe(false)
  }, SHELL_TEST_TIMEOUT)

  it('fails when the server never becomes healthy, and says how long it waited', async () => {
    const workspace = createWorkspace()
    const result = await runDeploy(
      workspace,
      localArgs(workspace),
      { FAKE_HEALTH_CODE: '7' },
      // The SHELL budget, not the health wait: `localArgs` already sets
      // `--health-timeout 3`. 60 s was the whole race and the loaded suite lost
      // it ("HARNESS_TIMEOUT: the shell did not finish within 60000ms").
      180_000,
    )
    expect(result.status).not.toBe(0)
    expect(result.output).not.toContain(SUCCESS_MARKER)
    expect(result.stderr).toContain('did not answer')
  }, SHELL_TEST_TIMEOUT)

  it('fails when the SERVED bundle is not the bundle that was built', async () => {
    // THE THREE-DAY OUTAGE. Caddy's root pointed at a directory the deploy
    // does not write to, so the public URL served the old build while every
    // check against the server's own port served the new one.
    const workspace = createWorkspace()
    fs.writeFileSync(
      path.join(workspace.servedDir, 'bootloader.abc123.js'),
      'console.log("the OLD bundle");\n',
      'utf8',
    )
    const result = await runDeploy(workspace, localArgs(workspace))
    expect(result.status).not.toBe(0)
    expect(result.output).not.toContain(SUCCESS_MARKER)
    expect(result.stderr).toContain('served bundle does not match')
  }, SHELL_TEST_TIMEOUT)

  it('fails when the public path does not serve the new bundle at all', async () => {
    // The stale root, exactly: the file the build produced is not on the
    // serving path, so the request 404s.
    const workspace = createWorkspace()
    fs.rmSync(path.join(workspace.servedDir, 'bootloader.abc123.js'))
    const result = await runDeploy(workspace, localArgs(workspace))
    expect(result.status).not.toBe(0)
    expect(result.output).not.toContain(SUCCESS_MARKER)
  }, SHELL_TEST_TIMEOUT)

  it('refuses to restart a release that is missing a file the server reads at boot', async () => {
    // `SpawnSystem` reads `player_v1.json` at MODULE LOAD and throws
    // without it. A deploy that ships a release without it installs a
    // server that cannot start, and the symptom is a crash loop rather
    // than a deploy error.
    const workspace = createWorkspace()
    fs.rmSync(path.join(workspace.repoDir, 'server', 'src', 'prefabs', 'player_v1.json'))
    const result = await runDeploy(workspace, localArgs(workspace))
    expect(result.status).not.toBe(0)
    expect(result.output).not.toContain(SUCCESS_MARKER)
    expect(result.stderr).toContain('player_v1.json')
    expect(stubLog(workspace).some((line) => line.startsWith('systemctl'))).toBe(false)
  }, SHELL_TEST_TIMEOUT)

  it('fails when the remote ssh cannot be established', async () => {
    const workspace = createWorkspace()
    const result = await runDeploy(
      workspace,
      [
        '--target', 'remote',
        '--host', 'root@box',
        '--repo-root', toShellPath(workspace.repoDir),
        '--release-dir', toShellPath(workspace.releaseDir),
        '--data-dir', toShellPath(workspace.dataDir),
        '--backup-dir', toShellPath(workspace.backupDir),
        '--public-url', 'http://served.local',
        '--health-url', 'http://served.local/status',
        '--skip-build',
      ],
      { FAKE_SSH_CODE: '255' },
      60_000,
    )
    expect(result.status).not.toBe(0)
    expect(result.output).not.toContain(SUCCESS_MARKER)
  }, SHELL_TEST_TIMEOUT)

  it('deploys, verifies and reports success — and the success marker is the LAST thing it says', async () => {
    // The case that makes every other case mean something. A script that
    // always failed would pass all of the failure cases above.
    const workspace = createWorkspace()
    const result = await runDeploy(workspace, localArgs(workspace))
    expect(result.status).toBe(0)
    expect(result.stdout).toContain(SUCCESS_MARKER)
    expect(result.stdout.trim().endsWith(SUCCESS_MARKER)).toBe(true)
    expect(result.stderr).not.toContain('DEPLOY_FAILED')

    // The order is the contract: copy, install target-native dependencies,
    // then restart.
    const log = stubLog(workspace)
    const firstRsync = log.findIndex((line) => line.startsWith('rsync'))
    const install = log.findIndex((line) => line.startsWith('npm install'))
    const restart = log.findIndex((line) => line.startsWith('systemctl'))
    expect(firstRsync).toBeGreaterThanOrEqual(0)
    expect(install).toBeGreaterThan(firstRsync)
    expect(restart).toBeGreaterThan(install)
    expect(log[install]).toContain('better-sqlite3@12.11.1')
  }, SHELL_TEST_TIMEOUT)

  it('ships the authenticated MQTT broker config with the server release', async () => {
    const workspace = createWorkspace()
    const result = await runDeploy(workspace, localArgs(workspace))
    expect(result.status).toBe(0)
    expect(fs.readFileSync(path.join(workspace.releaseDir, 'deploy', 'compose.mqtt.yml'), 'utf8'))
      .toContain('services:')
    expect(fs.readFileSync(path.join(workspace.releaseDir, 'deploy', 'mosquitto', 'mosquitto.conf'), 'utf8'))
      .toContain('allow_anonymous false')
    expect(fs.readFileSync(path.join(workspace.releaseDir, 'deploy', 'mosquitto', 'entrypoint.sh'), 'utf8'))
      .toContain('exec mosquitto')
  }, SHELL_TEST_TIMEOUT)

  it('takes a VERIFIED backup before it touches the release, and keeps the saves', async () => {
    const workspace = createWorkspace()
    const result = await runDeploy(workspace, localArgs(workspace))
    expect(result.status).toBe(0)

    // A backup script that never ran is a backup that does not exist.
    const backups = fs.readdirSync(workspace.backupDir)
    expect(backups.length).toBeGreaterThan(0)
    const backupDir = path.join(workspace.backupDir, backups[0])
    const archives = fs.readdirSync(backupDir).filter((name) => name.endsWith('.tar.gz'))
    expect(archives.length).toBeGreaterThan(0)
    for (const archive of archives) {
      expect(fs.statSync(path.join(backupDir, archive)).size).toBeGreaterThan(0)
    }
    // And the manifest the backup script wrote is a real checksum.
    expect(fs.existsSync(path.join(backupDir, `${archives[0]}.sha256`))).toBe(true)

    // The save is still there. The deploy rsynced over the RELEASE
    // directory; it must not have touched the data directory.
    expect(fs.existsSync(workspace.saveFile)).toBe(true)
  }, SHELL_TEST_TIMEOUT)

  it('does nothing at all in a dry run', async () => {
    const workspace = createWorkspace()
    const result = await runDeploy(workspace, localArgs(workspace, ['--dry-run']))
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('DEPLOY_DRY_RUN')
    expect(result.stdout).not.toContain(SUCCESS_MARKER)
    expect(stubLog(workspace)).toEqual([])
    expect(fs.readdirSync(workspace.backupDir)).toEqual([])
  }, SHELL_TEST_TIMEOUT)
})
