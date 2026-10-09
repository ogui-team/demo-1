/**
 * Production build: bundles the entire server into a single minified
 * Node.js file with dead-code elimination, ESNext target, and inlining.
 *
 * Replaces the plain `tsc` build for production deployments. The `tsc`
 * build remains for type-checking and development.
 *
 * Usage:
 *   node scripts/build.ts              # production build
 *   node scripts/build.ts --dev        # development build (no minify)
 *   node scripts/build.ts --watch      # watch mode
 */
import * as esbuild from 'esbuild';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = path.resolve(__dirname, '..');
const PROJECT_ROOT = path.resolve(SERVER_ROOT, '..');

const isDev = process.argv.includes('--dev');
const isWatch = process.argv.includes('--watch');

/**
 * No externals: everything (express, ws, @shared/contracts) is bundled into
 * the single output file so the VPS needs no node_modules directory.
 * Optional native speedups of ws (bufferutil/utf-8-validate) stay runtime
 * requires inside try/catch and fall back gracefully when absent.
 */

async function build(): Promise<void> {
  const outDir = path.join(SERVER_ROOT, 'dist-bundle');
  const outFile = path.join(outDir, 'server.js');

  // Ensure output directory exists
  fs.mkdirSync(outDir, { recursive: true });

  /** @type {import('esbuild').BuildOptions} */
  const buildOptions: esbuild.BuildOptions = {
    // Entry point: the server's main file
    entryPoints: [path.join(SERVER_ROOT, 'src', 'index.ts')],

    // Single-file bundle with all dependencies inlined
    bundle: true,
    outfile: outFile,

    // Target: modern Node.js (ES2022+)
    target: 'node20',
    platform: 'node',
    format: 'cjs',

    // Minification for production
    minify: !isDev,
    minifyWhitespace: !isDev,
    minifyIdentifiers: !isDev,
    minifySyntax: !isDev,

    // Dead code elimination
    treeShaking: true,

    // Source maps for production debugging
    sourcemap: !isDev ? 'linked' : false,

    // Metafile for bundle analysis
    metafile: true,

    // Legal comments: strip in production
    legalComments: isDev ? 'eof' : 'none',

    // Drop console.log in production (keep console.error/warn)
    // drop: !isDev ? ['console'] : [],

    // Define replacements
    define: {
      'process.env.NODE_ENV': isDev ? '"development"' : '"production"',
    },

    // Banner with build info
    banner: {
      js: `/**
 * PS1 Game Server - Production Bundle
 * Built: ${new Date().toISOString()}
 * Mode: ${isDev ? 'development' : 'production'}
 * Node: ${process.version}
 */`,
    },

    // Log level
    logLevel: 'info',

    // Keep names for better stack traces in production
    keepNames: true,

    // Splitting: false for single-file bundle
    splitting: false,

    // Chunk names (unused with splitting: false)
    chunkNames: '[name]-[hash]',

    // Asset names
    assetNames: '[name]-[hash]',

    // Public path
    publicPath: '/',

    // Resolve extensions
    resolveExtensions: ['.ts', '.tsx', '.js', '.jsx', '.json'],

    // Main fields for package resolution
    mainFields: ['main', 'module'],

    // Conditions
    conditions: ['import', 'require', 'default'],

    // Packages: default ('bundle') — node_modules is inlined so the
    // deployed bundle is self-contained.
  };

  if (isWatch) {
    const ctx = await esbuild.context(buildOptions);
    await ctx.watch();
    console.log('[build] Watch mode enabled');
  } else {
    const result = await esbuild.build(buildOptions);

    // Write metafile for analysis
    if (result.metafile) {
      const metaFile = path.join(outDir, 'meta.json');
      fs.writeFileSync(metaFile, JSON.stringify(result.metafile, null, 2));
      console.log(`[build] Metafile written to ${metaFile}`);
    }

    // Print output size
    const stats = fs.statSync(outFile);
    const sizeKB = (stats.size / 1024).toFixed(1);
    console.log(`[build] Bundle written to ${outFile} (${sizeKB} KB)`);
  }
}

build().catch((error) => {
  console.error('[build] Build failed:', error);
  process.exit(1);
});
