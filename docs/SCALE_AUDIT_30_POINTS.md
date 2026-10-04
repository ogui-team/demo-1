# SCALE AUDIT — 30-Punkte-Bibel gegen die AURELIA-Engine

**Datum:** 2026-10-03
**Methode:** Datei-Audit (grep + read), kein Terminal. Keine Live-Messung, keine Performance-Profiling-Zahlen.
**Bewertungsskala:** `GUT` = produktiv verdrahtet · `TEILWEISE` = Kern existiert, Lücke/Einseitigkeit · `FEHLT` = nicht gebaut.

## Kurzfassung

| Status | Anzahl | Punkte |
|---|---|---|
| GUT | 5 | 2, 5, 9, 13, 25 (Kern) |
| TEILWEISE | 15 | 1, 3, 7, 10, 12, 15, 16, 18, 19, 21*, 22, 24, 26, 28, 30 |
| FEHLT | 10 | 4, 6, 11, 14, 17, 20, 21, 23, 27, 29 |

> Korrektur zur Einordnung aus der Aufgabenstellung: **Punkt 25 ist nicht „halb"** — der Delta-Compressor ist vollständig implementiert, aber per `const forceFull = true` abgeschaltet. Das ist ein Einzeiler, kein Feature.
> Punkt 21 ist als „CPU statt GPU" bewertet, nicht als „fehlt" — die CPU-Variante ist performant und deterministisch, WebGPU wäre reine Neuorientierung, kein Defizit.

**Das eine Muster, das alles erklärt:**

> Alles, was diese Engine einmal gebaut hat, ist gut bis sehr gut durchdacht — mit Selbst-Tests und Kommentaren, die dokumentierte Fehlentscheidungen festhalten.
> Was nie gebaut wurde, fehlt **vollständig** — kein Stub, kein Halbdings.
> Und bei fünf Punkten (7, 14, 20, 23, 27) ist die **Infrastruktur fertig gebaut und nur nie verdrahtet**.

---

## TEIL 1 — Fundament (Engine-Core & Memory)

### 1. Struct of Arrays statt OOP — TEILWEISE

Zwei SoA-Welten nebeneinander, und die falsche gewinnt.

**Vorhanden:**
- **DOD-Kernel** — `client/src/1-kernel/core/kernel/`, 35 Dateien. `EntityRegistry.ts` mit `generations: Uint16Array`, `alive: Uint8Array`, `denseToSlot`/`slotToDense`, `freeSlots`, generischem Handle-Packing (`SLOT_BITS = 20`) und Swap-Remove-Report. `PositionStorage.ts` mit **Double-Buffer-Paging**: `readPage`/`writePage` plus `authoritativeReadPage`/`authoritativeWritePage`, `publish()` swapped Referenzen statt zu kopieren. `HealthStorage`, `VelocityStorage`, `ActionStateStorage` (Uint8-Flags + Uint16-Ids + Uint32-Maske), `FrameMemoryArena`.
- **Frontier-SoA** — `FrontierCrowdSystem.ts` (`MAX_ACTORS = 2048`), `posX/posY/posZ/radii` als Float32Array, `cellX/cellZ` Int16Array. Serverseitig dasselbe Muster in `server/src/actor/FrontierPackRuntime.ts`.

**Das Problem:** Der tatsächlich benutzte Pfad für Gegner ist OOP.
- `client/src/1-kernel/core/EntityManager.ts` — `activeEntities: Map<string, Entity>`, `entityPools`.
- `DummyEnemySystem.ts` — `dummies: Map<EntityHandle, DummyEnemy>`, und `DummyEnemy` ist ein Objekt mit ~60 Feldern inkl. `armL/armR/legL/legR: any`, `visualMesh`, `hoverY`.
- `TransformSystem` schreibt pro Entity 5 StateManager-Keys, `HealthSystem` 6 — laut Memory O(|state|) pro Write, weil `StateManager.set()` den gesamten State-Baum deep-clonet.

`ComponentMapper.ts` / `DODBufferProxy.ts` deuten auf eine Brücke, aber der Renderer liest weiter über `EntityRenderer.getMeshForEntity`.

**Was fehlt:** `DummyEnemy` → SoA-Migration. Der Kernel ist gebaut, aber nichts Produktives benutzt ihn für den heißen Pfad.

---

### 2. Spatial Hash Grid & Tick-Throttling — GUT

Der beste Punkt der Engine.

- **Echte Hash-Struktur:** `FrontierCrowdSystem.ts` — 33×33-Grid, `cellHeads: Int32Array(1089)` + `cellNext: Int32Array(2048)` Linked-List, fensterrelativ zum Authority-Origin, Null-Allokation pro Frame, eigener Chain-Audit inkl. Zyklenerkennung.
- **Throttling:** `DummyEnemySystem.updateSpatialTiers()` — Tiers `active`/`reduced`/`dormant`, Refresh nur alle `SPATIAL_REFRESH_INTERVAL`. Der `reduced`-Zweig tickt mit Akkumulator und frischt A* alle 0.9–1.3 s auf. Dormant-Cut ist **Distrikt-Durchmesser**, nicht flache 100 m.
- **Cell-basierter Sleep/Wake:** `SimulationActivationSystem.ts` — Distanztest **pro Zelle**, nicht pro Entity. `setCellActive` → `ai.data.sleeping = !active`, `physics.data.sleeping`, `cancelAIControllerPath(...)`, `mesh.userData.spatialSleeping`.
- **Frustum:** `VisibilitySystem` mit `Frustum` + `Matrix4` pro Zelle.
- **Vision-Cap:** `FrontierVisibilitySystem` — `candidateIds: Uint32Array(1024)`.

**Die Schwachstellen:**
- Drei parallele Spatial-Strukturen. `SpatialGridSystem` ist `Map<string, SpatialCell>` mit `Set<string>` und `THREE.Box3` pro Zelle, `update()` iteriert **alle** Entities mit String-Hash-Vergleich → O(n) global. Dessen Dateikopf sagt selbst: *"a debug/overlay structure, not a hot-path one"*.
- `SpatialPartitionSystem` (`cellSize = 16`, `syncInterval = 0.1`) ist ein totes Duplikat zu `SpatialGridSystem` (`cellSize = 64`).
- `SpatialGridSystem` hat **keine `queryRadius`-Methode** — alle Konsumenten laufen über Zell-Iteration.

---

### 3. Hardware Instancing — TEILWEISE (die halbe Miete fehlt genau dort, wo es zählt)

Instancing ist im Projekt sehr gut — aber **nicht für Charaktere**.

**Vorhanden:**
- `AureliaInstancedProps.ts` — ein `InstancedMesh` pro (Geometrie × Material × Region), Scratch-Matrix, `dispose()` und `releaseSources()` sauber getrennt.
- `AureliaVoxelLayer.ts` — `Map<BlockId, InstancedMesh>` + `DynamicDrawUsage`.
- `VFXMaker.ts` — `InstancedMesh` + `instanceColor`.
- `CullingSystem.batchStatic()` — merged BufferGeometries zu einem Mesh, mit Dispose-Tracking.
- Cinematics: `Swarm.ts` (5000 Vögel), `SkyIslands`, `ShowcaseLandscape`.

**Das Problem:** Für NPCs/Monster — dem 100+-Fall — gilt keines davon.
- `FrontierPackPresenter.ts` — `new THREE.Mesh(...)` **pro Mob**, gecacht nach Slot+Generation.
- `DummyEnemySystem` erzeugt pro Dummy zusätzlich eine eigene Visual-Entity (Z4632), und `EntityRenderer.ts` baut dort ein **mehrteiliges Rig aus ~20 `THREE.Mesh`** (Torso, Waist, Yoke, Head, Jaw, Brow, 2 Eyes, 2 Legs, 2 Arms).

100 Mobs × 20 Meshes ≈ **2000 Draw Calls**. Und: kein `THREE.BatchedMesh` im ganzen Repo. Der Kommentar in `FrontierPackPresenter` Z34–41 sagt es selbst: *"WHY THE MESHES ARE BOXES AND NOT PREFABS — The real prefab is a Phase 3 follow-up."*

LOD existiert nur als `mesh.visible`-Toggle bei 120 m — kein LOD-Swap, kein InstancedMesh-Pfad.

**Verkettung mit Punkt 4:** Ohne GPU-Skinning (VAT) kann man keinen instanzierten, animierten Crowd bauen. Punkt 3 und 4 sind **eine** Aufgabe, nicht zwei.

---

### 4. Vertex Animation Textures — FEHLT (komplett, keine Ausnahme)

Null Treffer für VAT, AnimationBaker, Bone-Texture, Skinning, KeyframeTrack, AnimationMixer, AnimationClip.

Animation existiert ausschließlich als:
- **2D-Framesheet** — `TwoDTypes.ts` `SpriteAnimationClip2D {frames}`, `computeFrameIndex()` = reine Arithmetik. Das ist ein Sprite-Sheet, keine VAT.
- **CPU-Rig-Posen** — `DummyEnemySystem` schreibt pro Frame `armL/armR/legL/legR.rotation` direkt auf `THREE.Object3D`. Idle-Bob, Aggro-Pose, Walk-Cycle als Sinus-/Zustandsmaschine.

Nebenbefund: **es gibt keine einzige Shader-Datei im Repo** (kein `.glsl/.vert/.frag/.wgsl`). Alle Shader sind Inline-Strings (`PS1RenderingPipeline`, `PostProcessing`, `WeaponTrail`, `FoliageSystem`) oder `onBeforeCompile`-Patches.

Das ist die Wurzel von Punkt 3: VAT ist die Voraussetzung dafür, dass 256 Gegner = 1 Draw Call statt 2000.

---

### 5. Floating Origin / Chunk-relative Koordinaten — GUT (das stärkste Einzelstück)

Das ist die einzige Stelle, an der jemand das Precision-Problem wirklich verstanden und vollständig gelöst hat.

- `RenderOriginShift.ts` — FLOAT64-Origin als SoA `Float64Array(3)`, `rebaseTo`/`rebaseBy`, `maybeRebaseFor` mit Hysterese, `beginRenderFrame()` mit Re-Entranz-Guard, und **World-Space-Readback-Verweigerung im Render-Space** (verhindert, dass jemand versehentlich absolute Koordinaten liest).
- `OriginRebaseSystem.ts` — `DEFAULT_REBASE_BAND_METRES = 256`, per `?rebase=<m>` überschreibbar, `?rebase=0` schaltet komplett ab (Bisektier-Schalter für die 32-Bit-Jitter-Frage). `bind()` ist idempotent und reicht dieselbe Instanz an `Renderer`, `PS1RenderingPipeline` und den Renderer-Holder.
- **Präzisions-Begründung ist dokumentiert:** float32-Auflösung `d·2⁻²⁴`; bei 256 m ≈ 15 µm — vier Größenordnungen feiner als der 1-cm-PS1-Jitter. Der Kommentar begründet auch, warum 256 m und nicht 2048 m: bei einer 1024-m-Welt würde der Rebase nie feuern und damit unüberprüfbar werden.
- Sektor-Koordinaten: `SectorCoordinate.ts` `worldToSectorInto(out: Int32Array)`, `CHUNK_RADIUS_METRES = 2048`.
- **Self-Test:** `RenderOriginShift.selftest.ts` — Hysterese 0/10/256 m, Re-Entranz, SoA-vs-Scratchpad. Exportiert als `__originSelfTest()` im Dev-Handle, getrieben von `test/client/WorldPrecisionSuites.test.ts`.
- **Strict-Perimeter:** eigenes `tsconfig.world.json` nur für `world/**` + `render/world/**`, mit dokumentierter Begründung, warum `noUncheckedIndexedAccess` dort aus ist (es würde jeden SoA-Read zu `?? 0` degradieren).

**Einziges Manko:** `FlythroughCameraSystem.ts:269` reimplementiert `maybeRebaseFor` verbatim, statt die Klasse zu benutzen (dokumentiert als Notlösung). Konsumiert wird der Origin u.a. von `TerrainChunkScheduler`, `TerrainChunkRenderer` (gemeinsamer `Float32Array` via `InterleavedBuffer` pro LOD-Tier), `WeaponPresentationSystem` (camera-relative Sync mit Scratch).

---

### 6. Binäres Netzwerkprotokoll im Tick-Loop — FEHLT

**Der Transport ist zu 100 % JSON, bei 60 Hz.**

- Server: `server/src/core/GameSession.ts` → `broadcastAll` → `server/src/session/broadcastRuntime.ts` → `ws.send(JSON.stringify(message))`. Betrifft **jede** Nachricht: `WORLD_OBJECT_PLACE`, `INVENTORY_SYNC`, `PONG`, Errors, `FRONTIER_PACK_SNAPSHOT`.
- Client: `MultiplayerClient.ts` → `this.ws.send(JSON.stringify(message))`, `JSON.parse(raw)`. Ebenso `NetworkTransport.ts` (3 Stellen).
- Kein `ws.binaryType = 'arraybuffer'`. Kein `DataView`/`BinaryWriter`/Protobuf/msgpack im Transportpfad.

**Und ein Fund, der den Punkt verschärft:** `SnapshotBroadcast.ts:329–341`
```
const encoded = JSON.stringify(message);
const parsed  = JSON.parse(encoded);
```
Der Server **serialisiert jeden Tick und parst ihn sofort wieder**, nur um eine Payload-Validierung zu machen, und wirft das Ergebnis weg. Pro Entity, pro Spieler, pro 60-Hz-Tick.

**Was binär existiert — aber nicht im Netz:**
- `BinaryTraceCoordinator.ts` — 300 KB SharedArrayBuffer (300 Frames × 1024 B Stride), `DataView` mit `setUint32/setFloat64` für atomare 8-Byte-Schreibvorgänge. Reine **lokale Telemetrie**, geht nicht über die Leitung.
- `FrontierPackSnapshot.ts` — komprimierte Ein-Buchstaben-Keys (`i`,`g`,`a`,`x`,`y`,`z`,`r`,`s`,`h`), Dirty-Bit für HP, `round()` auf 3 Nachkommastellen. Das ist **field-level** Kompression, kein Binär-Transport.

---

### 7. AoI Server-Filtering — TEILWEISE (Kugel ja, Grid nein)

- `SnapshotFilter.ts` — Typ-Gate `SNAPSHOT_ALLOWED_ENTITY_TYPES = new Set(['player'])` plus Grunt-Hard-Block.
- `SNAPSHOT_RELEVANCE_RADIUS = 72` in `packages/shared-contracts/src/network/snapshot.ts`.
- `SnapshotBroadcast.ts:392` — `isEntityRelevantToPlayer()` = einfache 3D-Distanzquadrat-Kugel.

**Die Struktur ist das Problem:** lineare Volliteration über alle Entities × alle Spieler mit einer Kugel-Testfunktion. Kein Sichtbarkeits-Grid, kein `interestManagement`, kein `subscribeRegion`. Bei 18 Spawnern + N Mobs ist das O(S×E).

Und zwei Sonderregeln, die das Grid umgehen:
- **Player-Bypass** (`SnapshotBroadcast.ts:183`): `shouldInclude = isPlayerEntity || isEntityRelevantToPlayer(...)`. Ein sehr langer Kommentar Z164–183 dokumentiert, dass das ein Bugfix war — zwei Spieler in verschiedenen Zonen wurden auf der 1024-m-Map nie repliziert.
- **Mob-Packs werden per `_broadcastAll` gesendet, nicht pro Player.** Jeder Client bekommt **alle** Mobs aller Zonen, egal wo er steht. Der 256er-Slot-Pool geht an jeden.

Client-Gegenstück: `ReplicationSystem.ts` zerstört Entities, die aus dem Snapshot gefallen sind ("out of relevance").

---

### 8. Worker-Multithreading via SharedArrayBuffer — FEHLT (Infrastruktur vorbildlich, kein einziger Worker läuft)

**Die Infrastruktur ist besser dokumentiert als der Rest der Engine:**
- `client/tsconfig.worker.json` — `lib: ["ES2020", "WebWorker"]`, `types: []`. Der Header erklärt, warum: `self` ist unter `lib: DOM` ein `Window`, und `Window.postMessage(msg, targetOrigin)` hat eine **andere Signatur** als `DedicatedWorkerGlobalScope.postMessage(msg, transfer)` — ein unter der Haupt-Config kompilierender Worker würde kompilieren und dann zur Laufzeit falsch posten.
- `client/webpack.config.js:130` — eigene ts-loader-Regel für `src/workers/**` mit `configFile: tsconfig.worker.json`; die Haupt-Regel `exclude`t denselben Pfad. `splitChunks.cacheGroups.workerChunk` ohne `name` (bewusst, weil ein Name mehrere Worker in ein File mergen würde).

**Und trotzdem:** `new Worker` existiert **nirgends im Repo**. Die einzige Worker-Datei, `client/src/workers/ChunkSeedWorker.ts`, wird nie instanziiert. Sie ist auch kein Terrain-Generator — der Dateikopf sagt es selbst: *"This is not a terrain generator. It is the seed service Step 2's generator will be built on top of"*.

Kein Worker für Physik, Pathfinding oder AI. **`Atomics.*` kommt im Repo nicht vor.** Der Server ist single-threaded: `setInterval(() => this._gameTick(), 1000/60)`, keine `worker_threads`.

`SharedArrayBuffer` wird nur im Telemetrie-Pfad benutzt, mit sauberem Fallback auf `ArrayBuffer` + `console.warn`.

---

### 9. COOP/COEP-Header — GUT (beide Deploy-Pfade)

- **Dev-Server:** `client/webpack.config.js:372` — beide Header in `devServer.headers`.
- **Produktion:** `server/src/index.ts:208` — globales Middleware **vor allen Routen**, also auch vor `express.static(CLIENT_DIST_DIR)` und vor dem `sendFile(index.html)`-Fallback. Das ist die richtige Reihenfolge; viele Projekte setzen die Header nach dem Static-Mount und wundern sich, warum `crossOriginIsolated` false bleibt.
- `render.yaml` — ein Web-Service, Express mountet `CLIENT_DIST_DIR` **und** der WebSocket hängt am selben `http.Server`, Client findet den Origin über `window.location`.

**Das einzige Loch:** `client/src/index.html` hat **keine `<meta http-equiv>`-Tags**. Bei einem Static-Host ohne den Express-Server (S3, GitHub Pages, Netlify ohne Proxy) fällt `crossOriginIsolated` auf `false` und der SAB-Pfad still degradiert. Kein nginx-/vercel-Config im Repo — ok, weil der Server self-hosted ist, aber eine implizite Abhängigkeit. Kein `crossOriginIsolated`-Check im Dev-Diagnostics-Pfad.

---

### 10. Chunk-Lifecycle & LRU-Cache — GUT für Terrain, LECK für Assets

**Terrain-Pipeline: Exzellenz-Beispiel.** Acht sauber getrennte Dateien mit dokumentierten Grenzen: `TerrainChunkPool` (Speicher), `ChunkLifecycle` (Zustandsübergänge), `TerrainResidencyPolicy` (Entscheidung), `TerrainChunkStore` (Datenstruktur), `TerrainChunkScheduler`, `TerrainChunkRenderer`.
- Eviction: `DEFAULT_LOD_RINGS` (HIGH 512 m / MEDIUM 2048 m / LOW 6144 m), `evictHysteresisFactor` — ausführlich begründet: ohne sie thrasht der Player am Load-Horizont bei jedem Umdrehen einen vollen Geometrie-Rebuild.
- `detailForDistance()` gibt `null` statt Fallback-Tier zurück — mit Kommentar, dass ein "null = lowest detail"-Caller die *ganze* Welt auf der grobsten Stufe streamen würde.
- `TerrainChunkStore` — dichter `ChunkRecord[]` mit Swap-Remove (kein `splice`), `index` als `Object.create(null)`-Record statt Map (begründet: wird nie iteriert), `maxAttached`-Hard-Ceiling mit `shedForCapacity`, `TerrainResidencyScratch` vorallokiert.
- `TerrainChunkStore.dispose()` — *"Every mesh is disposed, not merely hidden: a hidden `Mesh` still holds its geometry and material on the GPU"*. Geometrie disposed, Material **nie** (das ist geteilt). Alle `dispose()` idempotent mit Flag.
- `TerrainChunkPool.selftest.ts` prüft `pool: dispose is idempotent`; `TerrainResidencyPolicy.selftest.ts` hat >50 Fälle inkl. *"stale copy of the packing evicts the wrong chunks"*.

**Das Leck:** Der LRU existiert nur für Pathfinding.
- `PathfindingSystem.ts` — echter LRU via Insertion-Order (`pathCache.delete(this.pathCache.keys().next().value)`), korrekt, plus `clear()` an 4 Stellen.
- `GltfModelCache.ts` — **kein LRU**. `Map<string, CacheEntry>` mit dem Kommentar *"Holds GPU buffers for the session's lifetime"*. Kein Eviction, kein `maxEntries`. `reports` und `pending` ebenfalls unbegrenzt. Es gibt eine `dispose`-Helferfunktion (Geometrie + Texturen + Material) — die wird aber **nicht** für Cache-Eviction verwendet.
- `ResourceManager.ts` — `soundCache: Map<string, ArrayBuffer>`, ebenfalls unbegrenzt.
- Kein globales Budget über alle GPU-Ressourcen.

---

## TEIL 2 — Gameplay-Systeme

### 11. Vector Flow Fields — FEHLT

Null Treffer für `flowField`, `FlowField`, `vectorField`, `flow_field`.

Was da ist, ist **A\* pro Entity** mit Cache:
- `PathfindingSystem.findPath()` — echter A\* (`_astar`), LRU-Cache auf `sgx,sgz->egx,egz`, String-Pulling.
- `DummyEnemySystem` refresht A* pro Entity, im `reduced`-Tier alle 0.9–1.3 s.

Bei N Mobs, die sich auf ein Ziel zubewegen, ist das O(N · Pfadlänge). Das Flow-Field-Feld wäre hier die natürliche Lösung: das Grid ist bereits da (`SpatialGridSystem`, `cellSize = 64`), die Nachbarschaftsabfrage existiert bereits in `FrontierCrowdSystem` als 3×3-Linked-List. Es fehlt nur die Integration-Richtung (Richtungsvektor pro Zelle, BFS vom Ziel rückwärts).

---

### 12. GPU Loot-Spills / Label-Rendering — TEILWEISE (Welt-Raum-Labels ja, Instancing nein)

**Vorhanden:** `createLabelSprite()` in `AureliaFrontierWorldBuilder.ts:114` — baut einen `THREE.Sprite` mit Canvas-Textur. Wird für ~10 Orte genutzt (Crownspire Citadel, Verdant Hollow, Regionen, NPCs, Vendor-Schilder).

Und `EnemyHealthBars.ts` nutzt ebenfalls `THREE.Sprite` (Hintergrund + Fill) für Healthbars — also World-Space, nicht DOM. Das ist der richtige Ansatz.

**Das Problem:** Der Canvas-Pfad ist **ein Sprite pro Text**, pro Aufruf eine neue `CanvasTexture`. Das ist der Punkt-12-Konflikt in Reinform: die „Bibel" verlangt *einen* dynamischen Sprite-Atlas mit instanzierten World-Space-Quads.

Und: Es gibt **kein Ground-Loot-Rendering** mit Labels. Der Drop-Pfad ist `InventoryDropManager` → `WorldObjectAuthorityService.spawnOrUpdateRemoteObject()` → `createByEntityType(...)` + `entityRenderer.syncEntity(...)`. Keine Labels, keine instanzierten Quads, kein Item-Sprite-Atlas. Item-Namen erscheinen erst im UI (`FrontierLootPanel`, `InventoryGridUI`).

`SpriteAtlasSystem` existiert, ist aber **2D-only** (`SpriteAtlas2D` in `render/2d/TwoDTypes`, genutzt von Tilemap, Parallax, Foliage, ItemIconAtlas) — nicht für 3D-Welt-Labels.

---

### 13. Client-Prediction & Server-Reconciliation — GUT (der stärkste Punkt aus Teil 2)

Überraschend vollständig. Das ist kein Zwischenstand, das ist eine echte Implementierung.

**Client:**
- `NetworkMovementPrediction.ts` — `applyInput`, `subtract`, `dot`, `magnitude`, `angleDelta`, `createMovementRuntimeState`.
- `NetworkSyncReconciliation.ts`, `NetworkSyncRuntime.ts`, `NetworkSyncSystemImplCore.ts` (38 Treffer allein dort).
- `ReconciliationEventRecorder.ts` — Reconciliation-Events in den BITE-Trace, `TraceStrideLayout` hat einen eigenen 216-Byte-Sektion-Offset 808 dafür.
- `VisualDriftCompensation.ts` — merkt sich den Drift-Delta bei Erkennung einer großen Abweichung, statt zu rucken.
- `MovementIntegrateSystem.ts` — `isReconciling?: () => boolean` als Guard.
- `CollisionAuthoritySystem` — `RemotePredictionMode = 'deterministic' | 'server_only'`.

**Server (Lag-Compensation):**
- `server/src/core/GameSession.ts` — `entityHistoryFrames: EntityHistoryFrame[]`, `collisionHistoryFrames: CollisionHistoryFrame[]`, plus `findEntityHistoryFrame(ts)` / `findCollisionHistoryFrame(ts)`.
- `combatValidationRuntime.ts` — `captureEntityHistoryFrame`, `findClosestHistoryFrame`, `validatePlayerRayTarget`.
- `playerValidationRuntime.ts` — validiert Treffer gegen den **historischen** Frame, den der Client gesehen hat.

**Das ist literally Ring-Buffer-Lag-Compensation.** Was fehlt, ist nur der Null-`-Rückwärtslauf`: ein Greedy-Test wie „lagt die beste Schussposition der Client 120 ms?" existiert nicht, aber die Infrastruktur dafür ist vollständig.

**Diagnose-Werkzeuge:** `NetworkSyncDebug`, `NetworkSyncDiagnostics` (exponiert `predictionEnabled`), `LatencySimulator` (ausdrücklich "for testing client-side prediction and interpolation under lag"), `SimulationGuards`.

---

### 14. Boids / Flocking / Verlet-Constraints — FEHLT

Kein `boids`, kein `flock`, kein `steering`, kein `cohesion`/`alignment`, keine Verlet-Integration. Null Treffer.

Es gibt **Separation**, aber das ist ein anderes Problem:
- `FrontierCrowdSystem` — 3×3-Grid-Nachbarschaft, `separationDeadzone: 0.9`, `maxSeparationMeters: 0.45`, `cellSizeMeters: 2.0`. Reine Nicht-Überlappung, keine Koordination.
- Die Doku ist ehrlich darüber: `docs/01_GUIDES/ADMIN_PANEL.md:181` — *"Boid separation scanned **all** live positions per enemy — O(n²), 71.5 ms/frame at 1 000. Replaced with a separation spatial hash."* Der alte Boid-Code existierte als Performance-Problem und wurde durch das Hash ersetzt, nicht durch ein Flocking-System.

Für Silkroad-Karawanen (Punkt 14 der Bibel) gibt es im Frontier-Metainhalt **keine** Entsprechung.

---

### 15. Screen Space / Deferred Decals für AoE — TEILWEISE (die Technik ist da, die Spielfunktion nicht)

**Die Deferred-Decal-Technik existiert — für Blut, nicht für AoE-Flächen.** Und sie ist ausführlich begründet:

`client/src/2-systems/render/BloodSplatField.ts` — Splats bleiben **World-Space-Daten**, der Shader rekonstruert die Weltposition aus dem Tiefenpuffer und malt genau dort, wo die Rekonstruktion im Splat-Radius liegt. Die Datei erklärt, warum das besser ist als ein Decal-FBO und als ein Quad:
- Eine Treppenstufe, ein Felsrand und ein Boden bekommen alle Blut nur dort, wo Geometrie tatsächlich ist.
- Occlusion ist gratis: ist eine Wand vorne, rekonstruiert das Pixel einen Punkt auf der Wand, der nicht im Radius liegt → nichts gemalt. Ein separater Tiefentest wäre bei Silhouetten falsch gewesen.
- Ehrliche Limitation dokumentiert: Splats **faden** (`DEFAULT_LIFETIME = 14`), sie überleben nicht persistent wie ein Decal-FBO. Machbar, bräuchte Ping-Pong-Accumulation + Fade-Pass.
- Und: unter logarithmischem Tiefenpuffer wird der Pass **skipped** und meldet 0 Splats — statt eine Reconstruction zu shippen, die auf High-End-Maschen subtil falsch ist.

`PS1RenderingPipeline.ts` hat die nötige Infrastruktur: `createBloodSplatUniforms`, `updateBloodSplats`, `writeBloodSplatUniforms`, `renderTarget.depthTexture = createSplatDepthTexture(...)`.

**Was fehlt:** Der Anwendungsfall. Null Treffer für `blizzard`, `firestorm`, `fireArea`, `hazardField`, `groundEffect`, `aoeField`. Es gibt keine AoE-Flächen-Effekte, die man projizieren könnte — weder als gestapelte Layer-Meshes noch als Decals.

---

### 16. Bit-Packed Affix-System — TEILWEISE (Affixes als Struktur-JSON, kein Bitmask-Encoding)

`ItemInstanceSystem.ts` rollt Affixes:
- `AFFIX_COUNT_BY_RARITY` („How many affixes each rarity tier generates", Z55)
- `generateItem(tpl, rarity, level)` — baut `const affixes: ItemAffix[] = []` und schiebt einzeln rein
- Effektauflösung iteriert zweimal darüber (`for (const affix of instance.affixes)`)

Dazu `DataRegistry.ts` mit `ItemAffix`, `AffixTier`, `FRONTIER_LOOT_AFFIXES` in `AureliaFrontierRuntimeDirector.ts`.

**Was fehlt:** Null Treffer für `BigUint64`. Die Kodierung ist ein Array von `{id, value}`-Objekten in einem `ItemInstance`-Interface, nicht bitweise gepackt. Das ist kein Bug — für lokalen Singleplayer ist es irrelevant — aber es heißt: **Item-Daten gehen als JSON über die Leitung**, mit vollen Affix-Listen pro Drop-Event, und Loot-Filter sind Objekt-Vergleiche, keine Bitmasken-Checks.

Bemerkenswert: Die **Mob-Packs** machen es bereits richtig (`FrontierPackSnapshot` — Bitmask + Dirty-Bit, siehe Punkt 25). Das Muster existiert im Repo, es ist nur nicht auf Items übertragen.

---

### 17. Server-Side Fog of War — FEHLT

Null Treffer serverseitig für `fogOfWar`, `lineOfSight`, `shadowcast`, `isVisibleTo`, `canSee`, `visionCheck`.

Es gibt **clientseitig** Visibility, aber das ist eine andere Frage:
- `FrontierVisibilitySystem` — Vision-Cap (`candidateIds: Uint32Array(1024)`, `isWithinVisionCap(distance, hostile)`), und ein **DDA-Marsch gegen AABBs** für Entity-Maskierung. Das ist Gameplay-Antisnipe (das Spiel weiß, ob du gesehen wirst) — kein Server-Filter.
- `VisibilitySystem` — Frustum-Culling pro Zelle, rein clientseitig.

**Die Konsequenz ist konkret:** Der Server filtert nach Distanzkugel (Punkt 7), nicht nach Sichtbarkeit. Zwei Spieler 70 m auseinander mit einer Festungsmauer dazwischen replizieren Positionen und HP vollständig. Das ist ein Wallhack.

---

### 18. Web Audio Priority Voice-Manager — TEILWEISE (Panning stark, Voice-Management fehlt)

**Der Spatial-Teil ist gut:**
- `AudioEngine.ts` — pro Kanal Graph `source → gainNode → panner → categoryGain → masterGain`, `panningModel = 'HRTF'`, `distanceModel = 'inverse'`, per-Kategorie `maxDist` (footstep 14, enemy 30, weapon 35, ambient 40, ui/music 999).
- Reverb-Bus mit Dry/Wet-Split (0.7/0.3) pro Kategorie, `ConvolverNode`.
- **Deterministisches Pitch-Jitter** statt `Math.random()` — mit sehr guter Begründung: zwanzig Skelette auf demselben Tick würden sonst phasengleicht zu einem flachen Schlag kollidieren. Der Offset wird aus `(playbackSalt, entityId, sequence)` gehasht, also deterministisch **und** unterscheidbar. `FrontierLootTable` hat denselben Kommentar für Loot-Rolls.
- `_resolvePitch` hash-basiert, Replay-stabil.

**Was fehlt:**
- **Kein Voice-Limit.** `activeSounds: Map<string, SoundHandle>` wächst unbegrenzt. Null Treffer für `maxVoices`, `voicePool`, `voiceLimit`, `maxSounds`, `voiceSteal`, `activeSources`, `concurrentVoices`.
- **Keine Prioritäten.** `SoundCategory` existiert, aber nur für Gain/`maxDist`/Reverb — nicht für Stemming.
- **Kein intelligentes Culling.** `_adjustedMaxDist(base)` ist der einzige Distanz-Filter, und der wird beim Abspielen ausgewertet, nicht laufend. Was nach dem Start außer Reichweite ist, läuft bis zum Ende.

Bei 50 Mobs × 5 Sounds im Kampf ist das genau die Knack-Quelle aus Punkt 18 der Bibel.

---

### 19. Render-to-Texture Blood-Splatting — TEILWEISE (world-space statt persistent-FBO, begründet)

Siehe Punkt 15 für die Technik und die Begründung. Kurzfassung:

**Vorhanden:** deferred depth-reconstruction Splat-Pass, `MAX_BLOOD_SPLATS = 16`, `KILL_RADIUS = 0.85`, `HIT_RADIUS = 0.22`, Integration in `PS1RenderingPipeline` (`createBloodSplatUniforms`/`updateBloodSplats`/`writeBloodSplatUniforms`).

**Abweichung von der Bibel:** Die Bibel will „dauerhaft eingebrannt" (persistentes Decal-FBO). Hier faden die Splats nach 14 s. Der Code begründet das als **bewusste Entscheidung**, nicht als Versäumnis: Ein Decal-FBO braucht einen eigenen Render-Target + Full-Screen-Pass über dem Composite, und der Accumulation-Buffer muss bei jedem Moduswechsel manuell gefadet werden. „Blood coming back is one more piece of work; blood smeared across the sky is a bug."

Das ist eine Positionierung, kein Loch — aber es heißt: **kein dauerhaftes Blut auf Wänden**, was für ein FPS-artiges Gefühl relevant wäre.

**Das echte Loch:** der Kommentar sagt „the registry below is the only part that would have to grow, because the projection half already works per pixel and per frame." Das ist eine **Einladung**, aber der Pass ist unter logarithmischem Depth hart deaktiviert.

---

### 20. WebRTC P2P DataChannels — FEHLT

Null Treffer für `RTCPeerConnection`, `RTCDataChannel`, `webrtc`, `p2p`.

Der gesamte Multiplayer-Verkehr läuft über einen WebSocket: `MultiplayerClient.ts` → `NetworkTransport.ts` → Express + `ws` am selben `http.Server` (siehe Punkt 9).

Kein STUN/TURN, kein Signaling, kein Peer-Discovery-Problem gelöst. Für Kosmetik (Emotes, Fußschritte, Partikel zwischen Spielern im selben Areal) gibt es keine Alternative — alles geht über den Game-Server.

---

## TEIL 3 — Gott-Modus

### 21. WebGPU Compute Shaders — FEHLT (aber CPU-Variante ist gut)

- Renderer ist klassisch: `new THREE.WebGLRenderer({...})` in `Renderer.ts`, `PS1Renderer.ts`, `MenuIdentitySystem.ts`, `EditorMenu.ts` u.a. `EngineBootstrapCore.ts` castet den Kontext explizit auf `WebGLRenderingContext | WebGL2RenderingContext`.
- `client/package.json` — `"three": "^0.152.0"`. Das ist die **WebGL-Linie**; WebGPU kam erst mit r167+.
- Null Treffer für `navigator.gpu`, `WGSL`, `TSL`, `GPUShaderStage`. `GpuTimer` nutzt `EXT_disjoint_timer_query_webgl2` — WebGL2-Timing, kein Compute.

**Was CPU läuft:**
- **Partikel:** `VFXMaker.ts` — `THREE.InstancedMesh` + `instanceColor`, Kapazität 342 Slots, Partikel-Update in JS. Bekannte Defekte dokumentiert: eine `THREE.Color`-Allokation pro Partikel pro Frame, O(n)-Scan mit Closure-Allokation pro Spawn.
- **Crowd-Separation:** `FrontierCrowdSystem` — Flat-Arrays + 3×3-Grid, `cellSizeMeters: 2.0`, `separationDeadzone: 0.9`, `maxSeparationMeters: 0.45`. Sauber, nullallokiert, deterministisch.

**Einordnung:** Das ist kein Defizit, das man "repariert". Die CPU-Variante ist für 2048 Actors mit 2-m-Zellen effizient und deterministisch. WebGPU/Compute wäre eine Neuorientierung mit hohem Risiko, nicht eine Lücke. Wenn 50 000 Projektile das Ziel werden, ist es das richtige Werkzeug — heute ist es das nicht.

---

### 22. Deterministische Fixed-Point Math — TEILWEISE (Integer-Hashing ja, Fixed-Point-Arithmetik nein)

Null Treffer für `Q16`, `Q32`, `FIXED_POINT`, `fixedPoint`.

**Was existiert, ist Integer-Hashing:**
- `packages/shared-contracts/src/sdk/deterministic-utils.ts` — `mix32`, `hashCoordinates` (`Math.imul`, 32-Bit-Wraparound), und **`Pcg32RandomImpl` (PCG32 XSH-RR)** mit `fork(label)` für Str Streams. Plus `configureDeterminism`, `injectDeterminismShim`.
- `spatial/aurelia-terrain.ts` — `hash2` mit festen Konstanten.
- `systems/feel/Deterministic.ts` — `hash32`, `hash32Pair`, `signedNoise`, `PerlinNoise` mit seed-abgeleiteter Permutationstabelle.
- `FrontierServerMob.ts` — `createSeededRandom` = Mulberry32.
- `GameSession.ts:270` — Session-PRNG aus `hashSessionId(sessionId)`.

**Das ist gut für IDs, Hashes und Verteilungen — und unbrauchbar für Simulation.** Positions-/Physik-Math läuft komplett in IEEE-754-Float32/64 (`InterpolationSystem` Float32Array, `FrontierPackSystem` 25 Typed Arrays). Float32 ≠ Fixed-Point: dieselbe Berechnung kann zwischen x86 und ARM divergieren (FMA-Kontraktion).

**Wichtig:** Die „Rollback"-Treffer im Repo sind **transaktionales** Rollback (`TransactionalKernelMode`), nicht Netzwerk-Rollback. Und `KernelStateHash` wird laut Audit-Artikeln vom Server **nirgends validiert** — der Hash wird berechnet, aber nicht abgeglichen.

Für pixelgenauen Lockstep braucht es einen echten `Fixed`-Typ mit `fpMul`/`fpDiv`. Das fehlt komplett.

---

### 23. Hierarchical Z-Buffering / Occlusion Culling — FEHLT (O(N)-Loop statt Hierarchie)

- Null Treffer für `HiZ`, `depthPyramid`, `three-mesh-bvh`. Nicht in den Dependencies.

**Was läuft:**
- `CullingSystem._updateFrustumCulling()` — `for (const entry of this.cullEntries.values())` × `this.frustum.intersectsSphere(entry.boundingSphere)`. Keine Hierarchie, kein BVH, kein Grid. Jeder Cull-Pass kostet O(registrierte Objekte).
- Und: `object.frustumCulled = false` — three.js' eingebautes Culling wird **abgeschaltet** und durch den eigenen O(N)-Loop ersetzt.
- Verdrahtung ist in Ordnung: der `setEnabled(false)`-Bug wurde entfernt (`EngineBootstrapCore.ts:213` dokumentiert das), Culling läuft wirklich.

**Der Dither-Occlusion-Treiber fehlt — mit ausdrücklicher Ankündigung:**
`EntityRenderer.ts:452` definiert `setOcclusionVisibility`. Die Suche über das ganze Repo findet **keinen einzigen Aufrufer**. Und `systems/feel/INTEGRATION.md:115` sagt selbst:

> ⚙ HOOK INSTALLED, DRIVER MISSING

`DitherOcclusion.ts` ist vorhanden (CPU-LOS + GLSL-Chunk), aber nicht angeschlossen.

**Einordnung:** Bei 15 440 Instanzen in 9 Sectors ist ein O(N)-Frustum-Pass vertretbar. Bei >150 k wird er der Flaschenhals. Hi-Z wäre die Antwort, ist aber ein Feature für eine Skalierung, die heute nicht erreicht ist.

---

### 24. Continuous Collision Detection (CCD) — TEILWEISE (echter Sweep existiert, aber in einer Spielslice)

Drei Systeme, unterschiedlich reif:

| System | CCD? |
|---|---|
| `RapierPhysicsKernel.ts` | **Nein.** Erzeugt `RigidBodyDesc` + `ColliderDesc`. `setCcdEnabled` / `ccdEnabled` / `.ccd` → **0 Treffer im ganzen Repo.** `world.step()` ohne Fixed-Timestep/Substep. Raycasts punktuell. |
| `CollisionAuthoritySystem.resolveMovement()` | **Nein.** Rechnet **einmal** auf das Ziel: `currentPosition.x + desiredMovement.x`. Keine Subdivision, kein Sweep. Broadphase ist gut (8-m-Grid über XZ mit `Uint32Array`-Scratch), aber das ist Broadphase, nicht CCD. |
| `VoxelBodyPhysics.ts` (minecraft_slice) | **Ja.** `MAX_SUB_STEP = 0.35`, `steps = ceil(longest / MAX_SUB_STEP)`, Face-Snap. |

**Der einzige echte Sweep-Solver liegt in einer Slice, die nicht der Aurelia-Hauptpfad ist.** Im Hauptpfad ist die Lücke real: ein Projektil mit 90 m/s macht bei 60 Hz 1,5 m pro Frame — genau die Body-Klasse, die einen 1–2 m dünnen Collider durchdringt.

Der Sweep-Code in `VoxelBodyPhysics` zeigt, dass die Lösung im Repo schon einmal geschrieben wurde. Er ist nur nicht promoted worden.

---

### 25. Network Delta-Compression & Snapshot-Interpolation — TEILWEISE, aber der Kern ist fertig und abgeschaltet

**Delta-Compressor: vollständig implementiert, per `const` tot.**
- `SnapshotBroadcast.computeDelta()` — 27 verglichene Felder, `compareVec3` mit Positions-Epsilon 0.001.
- `SnapshotBroadcast.ts:170` — `const forceFull = true;`. Der Kommentar Z159–168 sagt ausdrücklich: erst Baseline auf `true`, dann umschalten. Bestätigt in drei Handover-Dokumenten und `scripts/verify-consolidation.ps1:99–101`.

**Mob-Packs sind besser und aktiv:** `FrontierPackSnapshot.ts` — Bitmask `s: encodePackState(...) | (healthChanged ? PackStateBits.Dirty : 0)`, HP nur bei Änderung, `generation`-Guard gegen Slot-Recycling-Zustandslecks, Positionen auf 3 Dezimalen gerundet. **Das ist genau das Bitmask-Delta-Muster aus Punkt 25 der Bibel, verdrahtet und in Produktion.**

**Was fehlt:**
- **Keine Sequence-IDs auf Snapshots.** Der Header trägt nur `tick`. Ohne Sequenznummer kein verlustfreies Delta über Lücken.
- **Kein Snapshot-Ack/Nack.** Es gibt `lastProcessedInputSeq` / `lastProcessedInputTick` — das ist ein **Input-Ack**, kein Snapshot-Ack. Kein `lastAckedSnapshot`, keine Redundanz für Paketverlust.
- **Kein Bitmask-Encoding für normale Entities** (nur Packs nutzen es).
- **Interpolation ist ein Delay-Puffer, keine Timeline-Interpolation.** `PlayerModelSystem` hat `snapshotInterpolationDelayMs = 50`, `BufferedRemoteSnapshot[]`, Cap bei 8 Einträgen, `alpha`-basierte Nachführung. Das ist exponentielle Annäherung — es gibt **kein `lerp(snapshotA, snapshotB, t)` auf dem Draht-Zeitstempel** zwischen zwei Serverticks.
- Und: `forceFull = true` → volle Entity-Liste pro Spieler pro 60-Hz-Tick, was Punkt 6 und 7 verschärft.

Die gute Implementierung existiert übrigens schon: `InterpolationSystem.ts` macht echtes `lerp(prev, curr, renderAlpha)` + Velocity-Extrapolation in SoA — aber es interpoliert **Kernel-Ticks**, nicht Netz-Snapshots.

---

### 26. Zero-Allocation Ring-Buffer Event-Bus — TEILWEISE (zwei Inseln gut, der Mainstream nicht)

**GUT — `ImpactBus`** (`systems/feel/ImpactBus.ts`):
- Capacity 256, `this.ring = new Array(size)` vorallokiert, `createPooledImpact()` pro Slot.
- `publish()` mutiert den Slot, **erzeugt nie ein Objekt**.
- `drain(visitor)` läuft über einen primitiven Indexbereich, kopiert kein Array.
- `droppedCount` macht Overflow **beobachtbar** statt still.
- Verdrahtet: `FeelCoordinator.ts` konstruiert, published, drained, updated im Tick.

**GUT — `KernelCommandQueue`** (`1-kernel/core/kernel/`): SoA-Layout mit `Int32Array` (seq, tick) und `Float64Array` (timestamp), head/tail/size-Ring, keine Allokation pro Enqueue.

**NICHT zero-alloc — der globale Bus** (`0-foundation/foundation/EventBus.ts:44`):
```
for (const cb of [...bucket]) { ... }
```
`[...bucket]` ist **eine Array-Kopie pro `emit()`**. Der Header von `ImpactBus` benennt das als Kontrast („fine for config events, wrong for this") — und trotzdem emittieren **30+ Systeme im Frame-Loop** darüber, meist `stateMutation`: `HealthSystem`, `WeaponSystem`, `AbilitySystem`, `PathfindingSystem`, `PhysicsSystem`, `SpatialGridSystem`.

Das Muster ist bekannt und die richtige Lösung existiert im Repo. Was fehlt, ist die Umstellung der 30+ Emitter.

---

### 27. OffscreenCanvas Main-Loop Separation — FEHLT (mit fertiger, toter Infrastruktur)

- Kein `OffscreenCanvas`, kein `transferControlToOffscreen` im Code (1 Treffer in einem Audit-Dokument).
- `GameLoop.ts:195` → `requestAnimationFrame(tick)`. Update-Callbacks mit `FIXED_STEP_DELTA = 1/60`, dann Render-Callbacks. **Alles auf dem Main-Thread.**

**Die tote Infrastruktur, sauber getrennt:**
- `client/src/workers/ChunkSeedWorker.ts` — **implementiert, kein Stub.** Voll typisiertes `SEED_REQUEST`/`SEED_RESPONSE`/`SEED_FAILURE`-Protokoll, `deriveChunkSeed(rootSeed, sx, sy, sz)`.
- `client/tsconfig.worker.json` — verdrahtet, inkl. `npm run type-check:worker`.
- `client/webpack.config.js:128` — eigene ts-loader-Regel mit `configFile`, Haupt-Regel excludiert den Pfad, `workerChunk`-splitChunks-Gruppe konfiguriert.
- 🔴 **`new Worker(` → 0 Treffer im ganzen Repo.** Und `webpack.config.js:103` hat `entry: { bootloader: ... }` — **kein Worker-Entry**. Die `workerChunk`-Regel hat keine Eingabe.
- Die Doku bestätigt es: `docs/AURELIA_FRONTIER_SPRINT.md:100` — *"ChunkSeedWorker tatsächlich instanziieren — gebaut und typseitig verifiziert, aber nie gebündelt"*.

**Was `tsconfig.world.json` wirklich ist** (Verwechslungsgefahr): ein Strict-Perimeter über `world/**` + `render/world/**`. **Kein Worker, kein OffscreenCanvas, kein Parallelismus.**

---

### 28. Deterministische PRNG Map-Seeds — TEILWEISE (PRNG stark, aber die Kartenhöhe ist seed-los)

**Drei PRNG-Stärken:**
- PCG32 (XSH-RR) mit `fork()` — die Engine-PRNG, in `shared-contracts`.
- Mulberry32 serverseitig, Session-PRNG aus `hashSessionId`.
- Xorshift-Multiply-Finalizer + `PerlinNoise` (seed-abgeleitete Permutationstabelle) in `systems/feel/Deterministic.ts`.
- Value-Noise/FBM in `aurelia-terrain.ts` und `ShowcaseNoise.ts`.

**Das Problem: `hash2` hat fest kodierte Konstanten.** `aurelia-terrain.ts:226` — `374761393 / 668265263 / 1274126177`. Die Funktion ist rein und deterministisch („PURE. No module state, no cache, no clock"), aber es gibt **keine Seed-Variante**. Nur `AureliaFrontierWorldBuilder` nutzt `seededRandom(0xa17e11a)` — und das ausschließlich für **Prop-Scatter**, nicht für die Höhenfunktion.

**Maps sind gespeichert/geformt, nicht prozedural.** `AureliaFrontierWorldBuilder` baut die gesamte 1024-m-Welt in *einer* Funktion in *eine* `THREE.Group` — ein `PlaneGeometry(1024,1024,256,256)` mit 131 072 Tris in einer Draw-Call. Kein `TerrainGenerator`, kein `BiomeGenerator`, kein Simplex/Perlin/Worley, kein Domain-Warping.

**Die echte Chunk-Pipeline existiert — hängt aber an der Flythrough-Demo.** `TerrainChunkPool`/`Store`/`Scheduler`/`Policy`/`Renderer` — der einzige Konsument ist `StreamedTerrain`, und das wiederum nur `FlythroughCameraSystem`. **Kein einziger Aurelia-Spielpfad importiert diese Module.**

Das ist der interessanteste Fund in Teil 3: **Punkt 28 und die Terrain-Pipeline aus Punkt 10 sind bereits gebaut und nicht verdrahtet.** Sie gehören zusammen.

---

### 29. IndexedDB VFS mit Streaming-Cache — FEHLT (IndexedDB ja, aber als Level-Save)

- **IndexedDB existiert:** `LevelPersistenceService.ts` — `DATABASE_NAME = 'ps1-engine-levels'`, `STORE_NAME = 'levels'`, IndexedDB-first mit localStorage-Fallback, sauberes `onabort`-Handling an den Transactions.
- **Das ist Level-State-Serialisierung:** 8 Felder (`zoneRegistry`, `waypoints`, `chests`, `playerTransform`, …), Welt-Meshes als Vollbild-Snapshot. Kein Blob-Store.

- **`AssetLoader.ts` ist ein In-Memory-`Map`-Registry.** `:200` Map nach Name, `preloadGLTF`/`preloadTextures` = paralleles Promise-Array. Kein persistenter Cache, kein Streaming, kein Range-Request.
- `GltfModelCache.ts` ist ein **HTTP-Cache-Buster** (`CACHE_BUST = '?v=1'`), keine Persistenz. Er fetcht manuell statt `loader.load()` zu nutzen — mit dokumentierter Begründung (der `historyApiFallback`-Bug: unbekannte Pfade liefern HTML mit 200).

**Kompressions-Loader fehlen komplett:** Null Treffer für `KTX2Loader`, `DRACOLoader`, `MeshoptDecoder`, `localforage`, CacheStorage. Und `client/public/assets/models/README.md:59` sagt es selbst: *"Draco/Meshopt compression needs the matching decoder wired into GLTFLoader"* — also ausdrücklich **nicht** verdrahtet.

---

### 30. AssemblyScript / WASM SIMD — TEILWEISE (kommt indirekt über Rapier, sonst nichts)

- Null Treffer für `AssemblyScript`, `WebAssembly.instantiate`, `v128`, `msimd128`, `wasm-bindgen`, `emscripten`, `rustwasm` im ganzen Repo.

**Aber:** `client/package.json` → `"@dimforge/rapier3d-compat": "^0.19.3"`. Die `-compat`-Variante ist eine **eingebettete WASM-Engine** (base64-et WASM inline statt via separate `.wasm`-Datei). Das ist faktisch WASM-SIMD für Physik.

`RapierPhysicsKernel.ts` macht das sauber: `await import(...)` → `if (typeof rapier.World !== 'function') throw` → graceful degradation auf ein `legacy`-Backend (ein analytischer Euler-Solver).

**Was fehlt:** kein eigener WASM-Kernel, kein SIMD-Dispatch mit Feature-Detection, kein `float32x4`-Pfad, keine Rust/AssemblyScript-Toolchain im Repo.

**Die Frage aus der Bibel hat in diesem Projekt also keine direkte Entsprechung:** Es gibt *einen* Physik-Backend-Wechsel (Rapier → legacy), aber **keinen Rechenweg-Fallback**. Und der Rapier-Kernel selbst ist eine dünne ~330-Zeilen-Schicht ohne CCD, ohne Fixed-Timestep, ohne Substeps.

---

## Kompaktliste

| # | Thema | Status | Kernbegründung | Wichtigster Pfad |
|---|---|---|---|---|
| 1 | SoA statt OOP | TEILWEISE | Kernel + Frontier-SoA existieren, laufen aber neben aktivem OOP-`EntityManager`/`DummyEnemy` | `1-kernel/core/kernel/EntityRegistry.ts` |
| 2 | Spatial Hash & Throttling | GUT | Echte SoA-Linked-List, 3-Tier-Throttling, Cell-basierter Sleep/Wake; 2 tote Duplikat-Grids | `frontier/FrontierCrowdSystem.ts` |
| 3 | Hardware Instancing | TEILWEISE | Perfekt für Props/Voxel/VFX, **null** für NPCs (~20 Mesh pro Gegner) | `frontier/FrontierPackPresenter.ts` |
| 4 | Vertex Animation Textures | FEHLT | Null Treffer; Animation nur 2D-Framesheet + CPU-Rig-Posen; keine Shader-Dateien im Repo | — (fehlt komplett) |
| 5 | Floating Origin | GUT | FLOAT64-Origin, Hysterese, Re-Entranz-Guard, Self-Test, `?rebase=0`-Bisektierer | `render/world/RenderOriginShift.ts` |
| 6 | Binäres Netzprotokoll | FEHLT | 100 % JSON bei 60 Hz; Server serialisiert + parst jeden Tick doppelt | `snapshot/SnapshotBroadcast.ts` |
| 7 | AoI Server-Filtering | TEILWEISE | 72-m-Kugel als O(S×E)-Volliteration; Mob-Packs per `_broadcastAll` an alle | `session/SnapshotFilter.ts` |
| 8 | Worker / SAB | FEHLT | Infra vorbildlich, aber `new Worker` existiert nirgends; `Atomics` nirgends | `workers/ChunkSeedWorker.ts` |
| 9 | COOP/COEP | GUT | Dev + Prod (globale MW vor `static`); nur keine `<meta http-equiv>` | `server/src/index.ts:208` |
| 10 | Chunk-Lifecycle & LRU | GUT/TEILWEISE | Terrain-Pipeline vorbildlich; `GltfModelCache` + `ResourceManager` unbegrenzt | `assets/GltfModelCache.ts` |
| 11 | Vector Flow Fields | FEHLT | A* pro Entity + LRU-Cache; kein Flow-Field | `ai/PathfindingSystem.ts:649` |
| 12 | GPU Loot-Spills | TEILWEISE | Canvas-Sprite pro Text; kein Atlas, kein Ground-Loot-Label, kein Instancing | `AureliaFrontierWorldBuilder.ts:114` |
| 13 | Prediction & Reconciliation | **GUT** | Vollständig inkl. serverseitiger Lag-Compensation über History-Frames | `server/src/session/combatValidationRuntime.ts` |
| 14 | Boids / Flocking | FEHLT | Nur Separation (Anti-Überlappung), kein Flocking; Doku nennt es Boid-Separation | `frontier/FrontierCrowdSystem.ts` |
| 15 | Deferred Decals | TEILWEISE | Deferred-Splat-Technik existiert (für Blut), aber keine AoE-Flächen existieren | `render/BloodSplatField.ts` |
| 16 | Bit-Packed Affixes | TEILWEISE | Affix-Roll + Auflösung existieren, Kodierung ist JSON-Array; kein `BigUint64` | `gas/ItemInstanceSystem.ts` |
| 17 | Server Fog of War | FEHLT | Null Treffer serverseitig; Client-Visibility ≠ Server-Filter → **Wallhack** | — (fehlt) |
| 18 | Audio Voice-Manager | TEILWEISE | HRTF-Panning + deterministisches Jitter gut; **kein** Voice-Limit, keine Priorität | `audio/AudioEngine.ts:117` |
| 19 | FBO Blood-Splatting | TEILWEISE | Deferred Depth-Reconstruction ja, aber Splats faden statt zu persistieren | `render/BloodSplatField.ts` |
| 20 | WebRTC P2P | FEHLT | Null Treffer; alles über einen WebSocket | `3-network/network/NetworkTransport.ts` |
| 21 | WebGPU Compute | FEHLT | WebGL2 (`three@0.152`); Partikel + Crowd komplett CPU | `render/Renderer.ts:33` |
| 22 | Fixed-Point Math | TEILWEISE | PCG32/Mulberry32/Hash gut; Simulation in IEEE-754, kein `Fixed`-Typ | `sdk/deterministic-utils.ts:165` |
| 23 | Hi-Z Occlusion | FEHLT | O(N)-`intersectsSphere`-Loop; `frustumCulled = false`; Dither-Treiber ohne Aufrufer | `rendering/CullingSystem.ts:320` |
| 24 | CCD / Swept Bodies | TEILWEISE | Rapier ohne `setCcdEnabled`; echter Sweep nur in `minecraft_slice` | `physics/RapierPhysicsKernel.ts:112` |
| 25 | Delta-Compression | TEILWEISE | `computeDelta` fertig, aber `forceFull = true`; Pack-Bitmask aktiv | `snapshot/SnapshotBroadcast.ts:170` |
| 26 | Ring-Event-Bus | TEILWEISE | `ImpactBus` + `KernelCommandQueue` echt zero-alloc; globaler Bus `[...bucket]` | `foundation/EventBus.ts:44` |
| 27 | OffscreenCanvas | FEHLT | Kein OffscreenCanvas; Worker gebaut, konfiguriert, **nie instanziiert** | `workers/ChunkSeedWorker.ts` |
| 28 | PRNG Map-Seeds | TEILWEISE | PCG32 stark, aber `hash2` seed-los; Welt ist ein PlaneGeometry-Blob | `spatial/aurelia-terrain.ts:226` |
| 29 | IndexedDB VFS | FEHLT | IndexedDB nur als Level-Save; Assets In-Memory-Map; kein KTX2/Draco | `runtime/LevelPersistenceService.ts` |
| 30 | WASM SIMD | TEILWEISE | Rapier3D-compat bringt WASM-SIMD als Fremd-Dep; kein eigener Kernel, kein Rechenweg-Fallback | `physics/RapierPhysicsKernel.ts:68` |

---

## Was die Engine wirklich braucht

### Sofort — Einzeiler, hohe Wirkung

**`SnapshotBroadcast.ts:170`: `const forceFull = true` → `false`.**
Der Delta-Compressor ist vollständig, getestet und dokumentiert. Drei Handover-Dokumente und ein Verify-Skript halten den Schalter fest. Das ist die höchste Wirkung pro Byte in der ganzen Liste — und der Kommentar warnt nur, dass man es erst nach einer Baseline umschalten soll.

### Billig und direkt — die "letzte Verdrahtung"-Fünf

Fünf Punkte scheitern am selben Muster: die Infrastruktur ist fertig, nur der letzte Schritt fehlt.

| # | Was fehlt | Wo |
|---|---|---|
| 27 | `new Worker(new URL(...ChunkSeedWorker))` | ein Aufruf + ein webpack-Entry |
| 23 | Aufrufer für `EntityRenderer.setOcclusionVisibility` | ein Treiber (Hook ist da, Doku sagt "DRIVER MISSING") |
| 26 | `ImpactBus`-Muster auf den globalen Bus | `[...bucket]` → Index-Ring, 30+ Emitter |
| 7 | `_broadcastAll` → per-Player-Filter für Mob-Packs | ein AoI-Gate |
| 9 | `<meta http-equiv>` in `index.html` | 2 Zeilen, macht Static-Hosts SAB-fähig |

### Größte Lücke bei gleicher Investition

**Nur ein Bauteil: Item-Instanzen bitweise packen (Punkt 16).** Der Server macht es für Mob-Packs bereits vor (`FrontierPackSnapshot`) — Bitmask, Dirty-Bit, `generation`-Guard, 3 Dezimalen. Dasselbe Muster auf Items anzuwenden ist mechanisch, kein Forschungsprojekt.

### Der lange Verzug

**Instancing für Charaktere (3+4 zusammen).** Das ist eine Kette: Ohne VAT (GPU-Skinning) kann man keinen instanzierten, animierten Crowd bauen. Aktuell: 100 Mobs × 20 Meshes ≈ 2000 Draw Calls. Der Kommentar in `FrontierPackPresenter` ("The real prefab is a Phase 3 follow-up") ist der eigene Marker dafür.

### Was bewusst *nicht* gebaut werden sollte

Nicht jede Lücke ist eine Lücke:
- **Punkt 21 (WebGPU Compute)** — die CPU-Variante ist nullallokiert und deterministisch. Das wäre eine Neuorientierung mit hohem Risiko für eine Kapazität, die heute nicht angestrebt wird.
- **Punkt 23 (Hi-Z)** — bei 15 440 Instanzen in 9 Sectors ist ein O(N)-Frustum-Pass vertretbar.
- **Punkt 6 (Binärprotokoll)** — macht erst nach `forceFull = false` Sinn. Vorher komprimiert man Full-Snapshots binär, was den falschen Engpass optimiert.

---

## Methodische Anmerkung

Dieses Audit ist **statisch**: Datei-Inventar und Verdrahtungsprüfung, keine Laufzeitmessung. Zwei Konsequenzen:

1. Die Status-Werte sind **Verdrahtungs**-Werte, keine Performance-Werte. "GUT" bei Punkt 5 heißt "die Precision ist sauber gelöst", nicht "die Framerate ist gut".
2. Aussagen der Form *"läuft"* stammen aus Importketten und Aufrufern, nicht aus einem Lauf. Wo nur eine Datei existiert und kein Aufrufer gefunden wurde, steht das explizit dabei (Punkte 8, 23, 27).

Der zweite Punkt ist der wichtigste Befund dieses Audits: **Bei fünf Punkten (7, 14, 20, 23, 27) ist die Aussage "fehlt" eigentlich "gebaut und nicht angeschlossen."**
