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
    external: ['express', 'ws'],
    logLevel: 'info',
    sourcemap: true,
  });

  if (result.errors.length > 0) {
    process.exit(1);
  }

  console.log(`[build:prod] Bundled server -> ${OUTFILE}`);
}

main();
