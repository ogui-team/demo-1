# Aurelia Frontier Engine

A browser 3D game engine (three.js, TypeScript, multiplayer) built by a solo dev.
Flagship product: **Aurelia Frontier** — the permanent hub world on Hetzner.

## Quick start

```bash
npm install
npm run dev:client          # builds shared contracts + starts client dev server
# open http://localhost:3000
```

For the full stack (client + server):

```bash
npm run dev
```

## What's in here

- `client/` — engine + games (layered: 0-foundation → 4-runtime)
- `server/` — authoritative multiplayer server
- `packages/shared-contracts/` — SDK + public API
- `docs/` — architecture, systems, doctrine
- `test/` — vitest suites (636 tests)

## Direction

Engine foundation first, then games on top. The voxel slice and minecraft demo are
reference implementations; Aurelia Frontier is the product.

## Validation

```bash
npm run type-check
npm run validate:architecture
npm run validate:doctrine
```
