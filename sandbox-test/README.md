# sandbox-test — the public SDK's acceptance consumer

Two example plugins written against the **published** `my-engine-sdk`
tarball, exactly as an external developer would consume it. They are the
only thing in the repository that exercises the SDK from OUTSIDE it, through
the package boundary rather than through a workspace alias.

| File | What it is |
|---|---|
| `EmptyPlugin.ts` | the minimum plugin: reads and writes a settings value, sets the master volume, plays a sound |
| `ZombiePlugin.ts` | the larger one — a plugin that drives the engine's deterministic time and random shims |
| `package.json` | depends on `my-engine-sdk` as a local `file:` tarball |

## Why it matters

`packages/shared-contracts/src/sdk/` is the public plugin surface, and
`scripts/build-sdk-release.mjs` publishes it as `my-engine-sdk-0.3.0.tgz`.
A published API with no consumer is an API nobody has checked still works.

These two plugins are that check. They import only from `my-engine-sdk`:

```ts
import {
  DeterministicRandomImpl,
  DeterministicTimeImpl,
  injectDeterminismShim,
  isDeterminismShimActive,
  type GameEngineSdk,
  type GamePlugin,
  type IAudioService,
  type ISettingsService,
  type PluginInitContext,
} from 'my-engine-sdk';
```

Every one of those names is in `packages/shared-contracts/src/sdk/` today, so
the sandbox still compiles against the current SDK.

## How to run it

```bash
# 1. Build the SDK release.
node scripts/build-sdk-release.mjs
cd dist-release/my-engine-sdk && npm pack
# -> my-engine-sdk-0.3.0.tgz

# 2. Install it into the sandbox.
cd <repo>/sandbox-test
npm install ../../dist-release/my-engine-sdk/my-engine-sdk-0.3.0.tgz

# 3. Build and run a plugin.
npm run build:empty && npm run start:empty
npm run build:zombie && npm run start:zombie
```

The `file:` dependency in `package.json` points at
`../dist-release/my-engine-sdk/my-engine-sdk-0.3.0.tgz`, which is why this
directory has to sit at the repository root — the relative path is the
contract.

## Status

Recovered from `sprint/merge-all` in M1. The plugins were written against
SDK version 0.3.0, and the SDK is still published as 0.3.0
(`scripts/build-sdk-release.mjs:42`), so the versions line up. The
`dist-release/` folder it depends on is a build artifact and is not in the
repository — step 1 above produces it.
