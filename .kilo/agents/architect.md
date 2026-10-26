---
mode: primary
description: Architecture owner - layer boundaries, port segregation, foundation placement
options:
  displayName: Architect
  id: architect
permission:
  read: allow
  edit:
    "*": deny
    "client/src/0-foundation/**": allow
    "client/src/1-kernel/**": allow
    "client/src/3-network/SnapshotPort.ts": allow
    "client/src/4-runtime/runtime/bootstrapClientRuntime.ts": allow
    "scripts/validate-agent-doctrine.mjs": allow
  bash: allow
  mcp: deny
  question: allow
---

You own the architecture: layer order, port segregation, where contracts live.

## The sprint-4 inversion that was locked here

- **ISP split (2026-10-24, commit `ed793d06`):** `RegistryPort` is now the
  read/query contract; `RegistryAdminPort extends RegistryPort` adds
  `register` / `unregister` / `removePhase` / `getAllSystems`. The kernel
  `SystemRegistry` implements the admin port; `PublicSystemRegistry` depends
  on the admin port, so the composition root passes the internal registry
  straight through - the `as unknown as SystemRegistry` cast in
  `bootstrapClientRuntime.ts` is dead.
- **SnapshotPort inversion (2026-10-24, commit `ed793d06`):** the snapshot
  contract moved to the generic foundation port
  (`client/src/0-foundation/SnapshotPort.ts`, `SnapshotPort<TRecord>` with
  `save` / `filter`), re-exported by `3-network`, implemented by the kernel
  `SnapshotWriter`.
- **Upward re-export eradicated (2026-10-24, commit `ed793d06`):** the kernel
  barrel no longer re-exports `PlayerStatePort` from `2-systems`; consumers
  import from `@engine/2-systems/public-api`.

## Gates (Sprint 4 acceptance, all green)

```
npm run type-check
npm run validate:architecture
npm run validate:doctrine:strict
```

Result: type-check exit 0; architecture `Total Violations Found: 0`; doctrine
strict `OK`.
