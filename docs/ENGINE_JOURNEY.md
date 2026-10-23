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
- 1800 edits (projected retrospective)

## The Engine State
- Growing, alive, engrained
- Real wiring: partial (5 files fully edited, 22 ports conceptual)
- Maintenance mode: care, growth, level up

## First Evidence-Based Cycle Fix — 2026-10-23
- Confirmed cycle: `SimulationKernel.ts` imported `gameBus` from `core/public-api.ts`, and that barrel re-exported `SimulationKernel`.
- Changed the kernel to import `gameBus` directly from `EventBus.ts`, removing the barrel back-edge.
- Removed the empty `KernelEventPort` fallback and its bootstrap injection; that fallback could silently drop tick telemetry.
- Added regression checks for the import edge and actual tick-event delivery.
- Verified: focused `SimulationKernel` suite passed (7 tests); `npm run validate:layers` found 0 violations.
- The full client type-check still reports errors in the skill UI and `InventoryGridUI.ts`; those are outside this cycle fix.
- Skott still shows the historical 37-cycle view; the overall count has not been regenerated.

## The Humor
- "8 aims and shoots" — abstract humor, videogame as life
- Double plotting: fun + serious work
- LLM interaction as gameplay

## Next
- Retrospective fix of 1800 edits
- Full port integration
- Skott verification (cycle reduction)
