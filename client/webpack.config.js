const path = require('path');
const webpack = require('webpack');
const HtmlPlugin = require('html-webpack-plugin');
const { BundleAnalyzerPlugin } = require('webpack-bundle-analyzer');
const SpeedMeasurePlugin = require('speed-measure-webpack-plugin');

const smp = new SpeedMeasurePlugin();

/**
 * Normalise a native absolute path into a forward-slash glob root.
 *
 * watchpack hands `watchOptions.ignored` entries to glob-to-regexp and matches
 * them against absolute paths. On Windows a raw `path.resolve()` result contains
 * backslashes, which glob-to-regexp treats as regex escapes; the `(` that
 * follows then looks like an unterminated group and throws, taking the dev
 * server down at startup. Converting separators keeps the match working.
 */
const toPosixGlob = (absolutePath) => absolutePath.split(path.sep).join('/');

// Serves `client/public/**` at the site root.
//
// Hand-rolled rather than using copy-webpack-plugin: it is one directory and
// one file type, and this repo has no install step available in every
// environment (terminal-less sessions included), so a dependency would be one
// more thing that can be missing. Handles both jobs it needs to:
//
//   dev  — `devServer.static` below serves it from memory, no plugin needed.
//   prod — this plugin emits it into `output.path`, otherwise every `.glb`
//          would 404 in a production build while working fine in dev.
//
// `.glb`/`.gltf`/`.bin`/`.png` are the only extensions it claims, so the copy
// can never shadow a webpack-generated bundle.
class CopyPublicAssetsPlugin {
  constructor(from, to) {
    this.from = from;
    this.to = to;
  }

  apply(compiler) {
    const { RawSource } = compiler.webpack.sources;

    compiler.hooks.thisCompilation.tap('CopyPublicAssetsPlugin', (compilation) => {
      compilation.hooks.processAssets.tap(
        {
          name: 'CopyPublicAssetsPlugin',
          // After the bundle is emitted but before the asset-manifest stage
          // runs, so the copied files land in the same manifest.
          stage: compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL,
        },
        () => {
          const fs = require('fs');
          const root = this.from;
          if (!fs.existsSync(root)) return;

          const walk = (dir, relative) => {
            for (const name of fs.readdirSync(dir)) {
              const absolute = path.join(dir, name);
              const relativePath = relative ? `${relative}/${name}` : name;
              const stats = fs.statSync(absolute);
              if (stats.isDirectory()) {
                walk(absolute, relativePath);
                continue;
              }
              // Extension allow-list: never emit anything the bundler owns.
              if (!/\.(glb|gltf|bin|png|jpg|jpeg|webp)$/i.test(name)) continue;
              compilation.emitAsset(
                path.posix.join(this.to, relativePath),
                new RawSource(fs.readFileSync(absolute)),
              );
            }
          };

          walk(root, '');
        },
      );
    });
  }
}

module.exports = (_env, argv = {}) => {
  const isProduction = argv.mode === 'production';
  const analyzeBundle = process.env.ANALYZE_BUNDLE === 'true';

  const config = {
    // Keep filesystem cache for production builds, but use in-memory cache in
    // dev to avoid stale managedPaths snapshots under Windows workspaces.
    cache: isProduction
      ? {
          type: 'filesystem',
          cacheDirectory: path.resolve(__dirname, '.webpack_cache'),
          buildDependencies: {
            config: [__filename],
          },
        }
      : {
          type: 'memory',
        },
    snapshot: {
      // Disable node_modules managed-path optimization to avoid false
      // "isn't a directory" warnings from FileSystemInfo on some setups.
      managedPaths: [],
    },
    entry: {
      bootloader: './src/bootloader.ts',
    },
    output: {
      path: path.resolve(__dirname, 'dist'),
      publicPath: '/',
      filename: isProduction ? '[name].[contenthash].js' : '[name].js',
      chunkFilename: isProduction
        ? '[name].[contenthash].bundle.js'
        : '[name].bundle.js',
      clean: true,
    },
    module: {
      rules: [
        // Phase 0 / B5: everything under `src/workers/` is transpiled against
        // tsconfig.worker.json (lib: WebWorker, no DOM) so a worker can never
        // type-check against `self: Window` and then mis-post at runtime.
        //
        // Keyed on the DIRECTORY, not a `*.worker.ts` filename suffix: a
        // case-sensitive `/\.worker\.ts$/` silently fails to match
        // `ChunkSeedWorker.ts`, which would hand the worker the main config and
        // reintroduce exactly the bug this rule exists to prevent. The directory
        // is the invariant, and tsconfig.worker.json includes the same path.
        //
        // This rule is listed FIRST and the main rule below EXCLUDES the same
        // path, so every existing `.ts`/`.tsx` file keeps the exact loader
        // chain it had before. No `oneOf` restructuring, no behaviour change for
        // the main bundle.
          {
            test: /[\\/]src[\\/]workers[\\/].*\.ts$/,
            use: {
              loader: 'ts-loader',
              options: {
                configFile: path.resolve(__dirname, 'tsconfig.worker.json'),
                transpileOnly: !isProduction,
                compilerOptions: {
                  sourceMap: !isProduction,
                  // `noEmit: false` OVERRIDES `tsconfig.worker.json`'s `"noEmit": true`.
                  //
                  // That setting is right for `npm run type-check:worker` (`tsc --noEmit`) and
                  // fatal here. `transpileOnly: !isProduction` means a PRODUCTION build runs
                  // ts-loader in full-program mode, where ts-loader needs tsc's real output; with
                  // `noEmit: true` tsc type-checks the worker correctly and then writes nothing,
                  // and ts-loader fails the module with:
                  //
                  //     Error: TypeScript emitted no output for client/src/workers/ChunkSeedWorker.ts
                  //
                  // So `npm run dev:client` worked, `npm run build:client:prod` did not, and the
                  // only symptom was a build error in a file nobody had edited. Overriding it
                  // here changes what the LOADER does and leaves the standalone type-check
                  // exactly as strict as it was — which is why the fix belongs in the loader
                  // rather than in the tsconfig.
                  noEmit: false,
                },
            },
          },
          exclude: /node_modules/,
        },
        {
          test: /\.tsx?$/,
          use: {
            loader: 'ts-loader',
            options: {
              configFile: path.resolve(__dirname, 'tsconfig.json'),
              transpileOnly: !isProduction,
              compilerOptions: {
                sourceMap: !isProduction,
              },
            },
          },
          exclude: /node_modules|[\\/]src[\\/]workers[\\/]/,
        },
      ],
    },
    resolve: {
      extensions: ['.ts', '.tsx', '.js', '.jsx'],
      alias: {
        '@engine': path.resolve(__dirname, './src'),
        '@engine/0-foundation': path.resolve(__dirname, './src/0-foundation'),
        '@engine/1-kernel': path.resolve(__dirname, './src/1-kernel'),
        '@engine/2-systems': path.resolve(__dirname, './src/2-systems'),
        '@engine/3-network': path.resolve(__dirname, './src/3-network'),
        '@engine/4-runtime': path.resolve(__dirname, './src/4-runtime'),
        '@shared/contracts': path.resolve(__dirname, '../packages/shared-contracts/src'),
      },
    },
    plugins: [
      new webpack.EnvironmentPlugin({
        SERVER_URL: '',
        SERVER_HTTP_URL: '',
        SERVER_WS_URL: '',
      }),
      new CopyPublicAssetsPlugin(
        path.resolve(__dirname, 'public'),
        '.',
      ),
      new HtmlPlugin({
        template: './src/index.html',
        chunks: ['runtime', 'bootloader'],
        filename: 'index.html',
        minify: {
          removeComments: false,
        },
      }),
      // Bundle analysis (run with: ANALYZE_BUNDLE=true npm run build)
      analyzeBundle && isProduction && new BundleAnalyzerPlugin({
        analyzerMode: 'static',
        reportFilename: 'bundle-report.html',
        openAnalyzer: false,
        generateStatsFile: true,
        statsFilename: 'bundle-stats.json',
        logLevel: 'info',
      }),
    ].filter(Boolean),
    optimization: isProduction
      ? {
          chunkIds: 'deterministic',
          runtimeChunk: 'single',  // Extract webpack runtime into separate chunk
          splitChunks: {
            chunks: 'all',
            minSize: 20000,
            maxAsyncRequests: 30,
            maxInitialRequests: 30,
            automaticNameDelimiter: '-',
            cacheGroups: {
              // ============= WORKER CHUNKS =============
              // Phase 0 / B5: worker entry files must be emitted as their own
              // chunks so `new Worker(new URL(...))` resolves to a separate
              // bundle instead of being inlined into the main payload.
              //
              // Deliberately NO `name` here: naming a splitChunks group forces
              // every matching entry into ONE shared file, which silently
              // merges two workers that ship different protocol versions. With
              // the name left unset, webpack keeps each entry's own chunk name
              // and `chunkFilename: '[name].bundle.js'` still makes them
              // identifiable in the network panel.
              workerChunk: {
                test: /[\\/]src[\\/]workers[\\/]/,
                priority: 60,
                minSize: 0,
                reuseExistingChunk: true,
              },

              // ============= VENDOR =============
              //
              // NOTE ON SIZE: the "37% of bundle" figure that used to sit here
              // came from a comment, never from a measurement — no
              // bundle-report.html / bundle-stats.json has ever been produced
              // (the analyzer only runs under ANALYZE_BUNDLE=true). Treat the
              // three-vendor chunk as "large", not as "37%".
              //
              // Three.js core is initial: `Renderer.ts` statically imports it,
              // so this group must stay initial.
              threeVendor: {
                test: /[\\/]node_modules[\\/]three[\\/]/,
                name: 'three-vendor',
                priority: 50,
                enforce: true,
                reuseExistingChunk: true,
                // Pinned to the initial graph on purpose. `splitChunks.chunks`
                // is `'all'` at the top of this block, and a group that fixes a
                // `name` merges every module it matches into ONE chunk —
                // async reachability included. That silently undid the
                // deliberate lazy import in
                // `AssetLoader.ts` (`import('three/examples/jsm/loaders/GLTFLoader.js')`,
                // 4435 lines, the only three addon this project uses): with
                // `chunks: 'all'` the loader landed in `three-vendor.js`, that
                // chunk is referenced by `index.html`, and the loader shipped
                // in the boot payload it was meant to stay out of. The tell was
                // that `client/dist/` contained no addon chunk at all.
                chunks: 'initial',
              },

              // The async half of three: addons reached through a dynamic
              // `import()`. No `chunks: 'all'` inheritance here on purpose —
              // pinning this group to `'async'` is what keeps the lazy load
              // lazy. Priority sits above `vendor` (30) so the generic vendor
              // group cannot claim these modules first.
              threeAddons: {
                test: /[\\/]node_modules[\\/]three[\\/]/,
                name: 'three-addons',
                priority: 55,
                enforce: true,
                reuseExistingChunk: true,
                chunks: 'async',
              },

              // All other vendors
              vendor: {
                test: /[\\/]node_modules[\\/]/,
                name: 'vendor',
                priority: 30,
                enforce: true,
                reuseExistingChunk: true,
              },

              // ============= ENGINE SUBSYSTEMS =============
              // Network subsystem (3-network) - distinct concern
              networkEngine: {
                test: /[\\/]src[\\/]3-network[\\/]/,
                name: 'network-engine',
                priority: 45,
                minSize: 0,
                reuseExistingChunk: true,
              },

              // Physics/Kernel core (1-kernel, 0-foundation) - performance critical
              physicsCore: {
                test: /[\\/]src[\\/](1-kernel|0-foundation)[\\/]/,
                name: 'physics-core',
                priority: 42,
                minSize: 0,
                reuseExistingChunk: true,
              },

              // Runtime systems (2-systems, 4-runtime) 
              runtimeSystems: {
                test: /[\\/]src[\\/](2-systems|4-runtime)[\\/]/,
                name: 'runtime-systems',
                priority: 40,
                minSize: 0,
                reuseExistingChunk: true,
              },

              // Core engine utilities
              engineCore: {
                test: /[\\/]src[\\/]1-kernel[\\/]core[\\/]/,
                name: 'engine-core',
                priority: 38,
                minSize: 0,
                reuseExistingChunk: true,
              },

              // Game-specific systems (can be lazy-loaded later)
              gameLogic: {
                test: /[\\/]src[\\/](games|2-systems[\\/]gameplay[\\/]game)[\\/]/,
                name: 'game-logic',
                priority: 35,
                minSize: 0,
                reuseExistingChunk: true,
              },

              // UI and diagnostics (lower priority)
              ui: {
                test: /[\\/]src[\\/]4-runtime[\\/](ui|diagnostics|editor|debug|audit)[\\/]/,
                name: 'ui-diagnostics',
                priority: 25,
                minSize: 0,
                reuseExistingChunk: true,
              },

              // Default for remaining app code
              appCommon: {
                minSize: 20000,
                priority: 10,
                reuseExistingChunk: true,
                name: 'app-common',
              },
            },
          },
        }
      : undefined,
    performance: isProduction
      ? {
          // Fail the build when any asset or entrypoint exceeds the budget so
          // the bundle budget gate is enforced in CI, not just warned.
          hints: 'error',
          maxAssetSize: 1200000,
          maxEntrypointSize: 1220000,
          assetFilter: (assetFilename) => !assetFilename.endsWith('.map'),
        }
      : false,
    devServer: {
      port: 3000,
      hot: true,
      compress: true,
      historyApiFallback: true,
      static: {
        // `historyApiFallback: true` answers every unmatched path with
        // index.html and a 200, so a missing `.glb` would otherwise arrive as
        // HTML and fail deep inside GLTFLoader with a JSON parse error instead
        // of a clear 404. `static` makes the real directory win for real paths.
        directory: path.resolve(__dirname, 'public'),
        publicPath: '/',
        watch: true,
      },
      client: {
        logging: 'warn',
      },
      // Local dev runs the client on 3000 and the game server on 8080. Proxy the
      // auth HTTP endpoint through the dev server so the browser treats it as
      // same-origin (no CORS preflight / credentials rejection).
      //
      // NOTE: `/ws` must NOT be proxied. webpack-dev-server 5 uses `/ws` for its
      // own HMR WebSocket; proxying it forwards the upgrade to the game server,
      // whose WebSocketServer only handles the root path (`/`) and answers with
      // index.html -> "Invalid frame header" spam + broken hot reload. The game
      // client connects to the game server directly (ws://localhost:8080), so the
      // proxy is not needed for it.
      proxy: [
        {
          context: ['/auth'],
          target: 'http://localhost:8080',
          changeOrigin: true,
          ws: true,
        },
      ],
      headers: {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
      },
    },
    mode: isProduction ? 'production' : 'development',
    devtool: isProduction ? false : 'source-map',
    // Only ./src is a source of truth. Everything else in the workspace
    // (tmp/, coverage/, dist-release/, the editor's own scratch output) must
    // not be able to trigger a rebuild, or writing to any of them reloads the
    // page the developer is currently testing in.
    //
    // watchpack feeds these strings straight to glob-to-regexp and tests the
    // result against ABSOLUTE paths, so they have to be absolute. They must
    // also use forward slashes: passing `path.resolve(...)` verbatim yields
    // `D:\...\tmp\**`, where `\` is a regex escape and `(` opens a group. That
    // crashed the dev server on startup with
    // "Invalid regular expression: /^D:\...\tmp\([^/]*)$/: Unmatched ')'".
    // `toPosixGlob` normalises the separators without changing the path.
    watchOptions: {
      ignored: [
        toPosixGlob(path.resolve(__dirname, '..', 'node_modules')),
        toPosixGlob(path.resolve(__dirname, '..', 'tmp')),
        toPosixGlob(path.resolve(__dirname, '..', 'coverage')),
        toPosixGlob(path.resolve(__dirname, '..', 'dist-release')),
        toPosixGlob(path.resolve(__dirname, 'dist')),
        toPosixGlob(path.resolve(__dirname, '.webpack_cache')),
      ],
    },
  };

  // Wrap with SpeedMeasurePlugin when analyzing (MEASURE_SPEED=true npm run build)
  if (process.env.MEASURE_SPEED === 'true' && isProduction) {
    return smp.wrap(config);
  }
  return config;
};
