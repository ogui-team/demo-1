// File: test/deploy/Caddyfile.test.ts
//
// THE PUBLIC SERVING PATH, GUARDED
// =================================
// The public domain is Caddy, and Caddy's `root` pointed at a directory the
// deploy does not write to. The domain served a three-day-old build while
// `http://<ip>:8080/` served the current one, so every check that used the
// IP passed and the only thing that was wrong was the one thing nobody
// checked.
//
// The root is the whole point of this file, so the root is what is asserted:
// the directory the deploy WRITES, and not its parent.

import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'

import { CADDYFILE } from './deployHarness'

const text = fs.readFileSync(CADDYFILE, 'utf8')

/** The `root * <path>` the site serves files from. */
function rootDirective(): string | undefined {
  const match = /^\s*root\s+\*\s+(\S+)\s*$/m.exec(text)
  return match ? match[1] : undefined
}

describe('deploy/Caddyfile', () => {
  it('is not empty, and has a root', () => {
    // THE PROOF THAT THE SCAN MATCHED.
    expect(text.length).toBeGreaterThan(200)
    expect(rootDirective()).toBeDefined()
  })

  it('serves the client from client/dist — the directory the deploy writes', () => {
    const root = rootDirective() as string
    expect(root).toMatch(/\/client\/dist$/)
    // The exact bug: the root was the PARENT of the directory the deploy
    // writes, so `file_server` answered from a stale tree.
    expect(root).not.toMatch(/\/client$/)
  })

  it('proxies the websocket to the game server', () => {
    // A websocket handshake is a GET for a path that does not exist on disk.
    // Without the matcher it falls through to the file server and the
    // client never connects.
    expect(text).toMatch(/@websocket/)
    expect(text).toMatch(/header\s+Upgrade\s+websocket/)
    expect(text).toMatch(/reverse_proxy\s+localhost:8080/)
  })

  it('serves the static files from disk and everything else from the game server', () => {
    expect(text).toMatch(/@static\s+file/)
    expect(text).toMatch(/file_server/)
    // The catch-all must come AFTER the static branch, or the API is
    // unreachable. The order in the file is the order Caddy evaluates the
    // `handle` blocks in.
    const staticAt = text.indexOf('file_server')
    const catchAllAt = text.lastIndexOf('reverse_proxy localhost:8080')
    expect(staticAt).toBeGreaterThan(-1)
    expect(catchAllAt).toBeGreaterThan(staticAt)
  })

  it('does not let a browser cache a build it cannot name', () => {
    // `no-store` on the static responses. The bundle's filenames carry a
    // content hash, so a per-path policy would be safe, but the failure this
    // file is about was a browser holding a stale shell.
    expect(text).toMatch(/Cache-Control\s+no-store/)
  })
})
