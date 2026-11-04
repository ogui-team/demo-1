// File: server/scripts/build.ts
//
// THE PRODUCTION SERVER BUNDLE
// ============================
// One esbuild call produces `server/dist-bundle/server.js`, which is the file
// the systemd unit runs (`/opt/game-server/dist-bundle/server.js`). Native
// modules stay external so the deploy can install the target platform binary.
//
// WHY `minify: true`
// ------------------
// The bundle was shipped unminified. It is loaded from disk on a 2 GB box and
// parsed by V8 on every start, and every byte of it is bytes the parser has
// to walk before the server accepts its first connection. Minifying is a
// one-line change with a measurable effect on the artifact's size and on the
// process's start-up time, and it costs nothing at runtime: the code is the
// same code.
//
// The client bundle has been minified by webpack's production mode since
// long before this; the server bundle was the one that was not.
//
// WHAT MINIFICATION DOES NOT CHANGE
// ---------------------------------
// esbuild's minifier renames local identifiers and strips whitespace and
// comments. It does not change behaviour — EXCEPT for code that reads a
// function or class NAME at runtime (`fn.name`, `constructor.name`). The
// server has no such dependency: a grep for `constructor.name` and for
// `\.name === '` over `server/src` returns only reads of DATA names
// (a room's name, a character's name, a metric entry's name), never a
// function's.
//
// The `.map` file is still emitted, so a stack trace from the minified
// bundle still points at the original source.

const esbuild = require('esbuild');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const ENTRY = path.join(ROOT, 'src', 'index.ts');
const OUTDIR = path.join(ROOT, 'dist-bundle');
const OUTFILE = path.join(OUTDIR, 'server.js');

function main() {
  fs.mkdirSync(OUTDIR, { recursive: true });

  const result = esbuild.buildSync({
    entryPoints: [ENTRY],
    outfile: OUTFILE,
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    external: ['express', 'ws', 'better-sqlite3'],
    logLevel: 'info',
    sourcemap: true,
    // The production bundle is minified. See the note at the top of the file.
    minify: true,
  });

  if (result.errors.length > 0) {
    process.exit(1);
  }

  console.log(`[build:prod] Bundled server -> ${OUTFILE}`);
}

main();
