// File: test/deploy/BackupScript.test.ts
//
// THE BACKUP, GUARDED
// ====================
// "A backup script that never ran is a backup that does not exist" — and a
// backup script that ran and wrote an EMPTY archive is the same thing with
// more steps. This suite runs the real `deploy/backup.sh` and then verifies
// the artifact INDEPENDENTLY: it re-reads the checksum with `sha256sum -c`
// and re-lists the archive with `tar -tzf`, using tools that did not write
// it.
//
// The independent verification is the point. A guard that re-runs the
// script's own check proves that the script agrees with itself, which is not
// the same fact as "the archive contains the saves".

import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'

import {
    createWorkspace,
    findBash,
    runBackup,
    runBashCommand,
    toShellPath,
  SHELL_TEST_TIMEOUT,
} from './deployHarness'

const bash = findBash()
const describeShell = bash ? describe : describe.skip

if (!bash) {
  // eslint-disable-next-line no-console
  console.warn('[deploy] no POSIX shell found — the backup script guards did not run')
}

/** The files of a directory, relative, sorted — the thing an archive must hold. */
function sourceFiles(root: string): string[] {
  const found: string[] = []
  const walk = (dir: string, prefix: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(path.join(dir, entry.name), relative)
      else found.push(relative)
    }
  }
  walk(root, '')
  return found.sort()
}

describeShell('deploy/backup.sh', () => {
  it('backs the saves up and VERIFIES the archive it wrote', async () => {
    const workspace = createWorkspace()
    const outDir = path.join(workspace.root, 'backup-out')
    const result = await runBackup(workspace, [
      '--data-dir', toShellPath(workspace.dataDir),
      '--data-dir', toShellPath(workspace.chatDir),
      '--out', toShellPath(outDir),
      '--label', 'test',
    ])

    expect(result.status).toBe(0)
    expect(result.stdout).toContain('BACKUP_OK')
    expect(result.stdout).toContain('BACKUP_SUMMARY')

    const backupDirs = fs.readdirSync(outDir)
    expect(backupDirs.length).toBe(1)
    const backupDir = path.join(outDir, backupDirs[0])
    const entries = fs.readdirSync(backupDir)
    // The archive is named after the directory it holds, and there are two of
    // them here (the data root and the chat history).
    const dataArchiveName = `${path.basename(workspace.dataDir)}.tar.gz`
    const archive = entries.find((name) => name === dataArchiveName)
    expect(archive).toBeDefined()
    expect(fs.statSync(path.join(backupDir, archive!)).size).toBeGreaterThan(0)

    // ── Independent verification 1: the checksum ─────────────────────────────
    // Re-read with `sha256sum -c`, by something that did not write it.
    const check = await runBashCommand(
      workspace,
      `cd "${toShellPath(backupDir)}" && sha256sum -c "${archive}.sha256"`,
    )
    expect(check.status).toBe(0)
    expect(check.stdout).toContain('OK')

    // ── Independent verification 2: the member list ─────────────────────────
    // The archive must hold EVERY file the source held, by name. A count
    // would not do: a tarball can hold the right NUMBER of the wrong files.
    const listed = await runBashCommand(
      workspace,
      `cd "${toShellPath(backupDir)}" && tar -tzf "${archive}" | sed 's|^\\./||' | sed '/^$/d' | grep -v '/$' | LC_ALL=C sort`,
    )
    expect(listed.status).toBe(0)
    const archived = listed.stdout.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
    expect(archived.sort()).toEqual(sourceFiles(workspace.dataDir))

    // And the chat history — the second data directory — is in there too.
    const chatArchive = entries.find((name) => name.startsWith('data') && name.endsWith('.tar.gz'))
    expect(chatArchive).toBeDefined()
  }, SHELL_TEST_TIMEOUT)

  it('fails when the data directory does not exist, rather than backing up nothing', async () => {
    const workspace = createWorkspace()
    const result = await runBackup(workspace, [
      '--data-dir', toShellPath(path.join(workspace.root, 'no-such-directory')),
      '--out', toShellPath(path.join(workspace.root, 'backup-out')),
    ])
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('BACKUP_FAILED')
    expect(result.stdout).not.toContain('BACKUP_OK')
  }, SHELL_TEST_TIMEOUT)

  it('fails on an EMPTY data directory, because an empty backup is not a backup', async () => {
    const workspace = createWorkspace()
    const emptyDir = path.join(workspace.root, 'empty')
    fs.mkdirSync(emptyDir, { recursive: true })
    const result = await runBackup(workspace, [
      '--data-dir', toShellPath(emptyDir),
      '--out', toShellPath(path.join(workspace.root, 'backup-out')),
    ])
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('empty')
    expect(result.stdout).not.toContain('BACKUP_OK')
  }, SHELL_TEST_TIMEOUT)

  it('rejects an unknown argument instead of ignoring it', async () => {
    const workspace = createWorkspace()
    const result = await runBackup(workspace, [
      '--data-dir', toShellPath(workspace.dataDir),
      '--out', toShellPath(path.join(workspace.root, 'backup-out')),
      '--compress', 'yes',
    ])
    expect(result.status).toBe(2)
    expect(result.stderr).toContain('unknown argument')
  }, SHELL_TEST_TIMEOUT)

  it('requires an output directory', async () => {
    const workspace = createWorkspace()
    const result = await runBackup(workspace, ['--data-dir', toShellPath(workspace.dataDir)])
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('--out')
  }, SHELL_TEST_TIMEOUT)
})
