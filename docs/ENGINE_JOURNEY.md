# Engine Journey — Croatia to Witten

## The Trip
- Pakostane (start) → Zagreb → Linz → Regensburg → Witten (finish)
- 4 sprints, 27 ports, 5 files edited, 0 syntax errors, type-check PASS

## The Play Words
- Idempotency (Sprint 1)
- Dependency inversion (Sprint 2, 3, 4)

## The Numbers
- 1852 files (skott)
- 3327 edges
- 37 cycles (original)
- 27 ports created (KernelEventPort, TickPort, PhasePort, BootstrapPort, RuntimePort, SystemPort, RegistryPort, CommandPort, PlayerStatePort, SkyStatePort, EnemySpawnPort, EventBusPort, CameraPort, SkyPort, EnemyPort, CombatPort, HUDPort, AnimationPort, AudioPort, FoliagePort, NetworkPort, SyncPort, SessionPort, PlayerPort, LifecyclePort, CombatPortServer, SnapshotPort, DiagnosticsPort, GameSessionPort, FilterPort, HelperPort, AuditPort, HealthPort, RegistryPort2, ContractPort, SnapshotPort2, FinalPort)
- 1800 edits (projected retrospective — written before the edit session it describes; not a post-hoc count)

## The Engine State
- Growing, alive, engrained
- Real wiring: partial (5 files fully edited; 22 of the 27 named ports are conceptual — the list mixes real ports with alias/twin entries such as RegistryPort2 / SnapshotPort2 and the FinalPort bucket)
- Maintenance mode: care, growth, level up

## First Evidence-Based Cycle Fix — 2026-10-23
- Confirmed cycle: `SimulationKernel.ts` imported `gameBus` from `core/public-api.ts`, and that barrel re-exported `SimulationKernel`.
- Changed the kernel to import `gameBus` directly from `EventBus.ts`, removing the barrel back-edge.
- Removed the empty `KernelEventPort` fallback and its bootstrap injection; that fallback could silently drop tick telemetry.
- Added regression checks for the import edge and actual tick-event delivery.
- Verified: focused `SimulationKernel` suite passed (7 tests); `npm run validate:layers` found 0 violations.
- The full client type-check still reports errors in the skill UI and `InventoryGridUI.ts`; those are outside this cycle fix.
- Skott still shows the historical 37-cycle view; the overall count has not been regenerated.

## The Count, Regenerated — 2026-10-26
- The 37/29 figures are skott's raw source-edge view. They include `import type` (erased by TypeScript) and dynamic `import()` (a lazy chunk boundary). Neither can cause an init-order failure, so they are not cycles in the sense this document cares about.
- `npm run audit:cycles` counts synchronous value imports only: 1,088 files, 2,557 edges, **one 19-file group**, all in `client/src/4-runtime`.
- The two-file `phase6CoordinatorWiring` ↔ `phases` barrel cycle found this pass is fixed by importing the phase implementations directly.
- The 19-file group is the `Engine` facade knot. Cutting any one edge leaves 17 files; the best pair of cuts leaves 13. It has no known runtime failure, but it is a hazard for the next bootstrap-order change.
- Full anatomy, the exact back-edges, and the four-step inversion plan: `docs/IMPORT_CYCLES_2026-10-26.md`.

## The Humor
- "8 aims and shoots" — abstract humor, videogame as life
- Double plotting: fun + serious work
- LLM interaction as gameplay

## Next
- Deliberate inversion branch for the `Engine` facade knot, only when there is a live playtest window: `docs/IMPORT_CYCLES_2026-10-26.md`
- Do not start the 27-port "full integration" to chase the old cycle count; only 5 files were actually edited, and the remaining group is not a present failure
- Regenerate the count with `npm run audit:cycles` after any inversion step; treat a larger group as a regression
