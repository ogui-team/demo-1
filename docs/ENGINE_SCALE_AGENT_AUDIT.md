# Engine-Scale-Audit: Die 10 "Global Agents"

**Datum:** 2026-09-28
**Scope:** Bestandsaufnahme von World-Partition, Rendering, Simulation, Loot, Audio, HUD und Persistenz in `client/` und `server/`.
**Status:** Recherche. Keine Code-Änderungen — mit Ausnahme der Authority-Validator-Verletzung in Abschnitt 16.

> ⚠️ **Zur Verlässlichkeit dieses Dokuments, geprüft am selben Tag:**
> Die **Architektur-, Skala- und Performance-Befunde** (Abschnitte 1-13) sind belastbar — sie wurden von mehreren unabhängigen Subagenten übereinstimmend berichtet, und die entscheidenden Codestellen wurden nachträglich direkt gelesen.
>
> Die **Bug-Liste in Abschnitt 15 ist NICHT verifiziert und enthält nachweislich Fehlmeldungen.** Drei gemeldete Bugs wurden stichprobenartig nachgeprüft und waren falsch:
> - `TitanChunkSerializer.ts:37` — „`Engine` nicht importiert" → **falsch**, `client/src/global.d.ts:36` deklariert `declare var Engine` global und ausdrücklich so gewollt.
> - `PreloadingStrategy.ts` — „hat keine import-Anweisung" → **falsch**, die Argumentation trägt wegen derselben Global-Deklaration nicht.
> - `GASBridge.ts:271-275` — „erzwingt `rarity:'Common'`" → **falsch attribuiert**; `GASBridge` hat 176 Zeilen und besitzt keine `createInstance`-Methode. Die Datei delegiert an `ItemInstanceSystem.createInstance` (Zeile 131), nicht geprüft.
>
> Zusätzlich verweisen mehrere Zitate auf Stellen **hinter dem Dateiende** (`GASBridge.ts:271-275` bei 176 Zeilen, `LevelPersistenceService.ts:441-470` bei 299 Zeilen). **Vor Arbeitsbeginn an einem Bug aus Abschnitt 15 gilt: zuerst die Stelle selbst lesen, nicht dem Zitat trauen.** Keine Code-Änderungen.

Dieses Dokument ist die Referenz für die Skalierungsarbeit. Jede Aussage ist mit `Datei:Zeile` belegt.

---

## 1. Scorecard

| # | Agent | Status | ~ | Kernproblem |
|---|---|---|---|---|
| 1 | World Partition & Chunk Streaming | 🟡 Subsystem existiert, **läuft nie** | 30 % | `TitanStreamingSystem` ist gebaut, aber nicht im Tick |
| 2 | GPU Instancing & Draw-Call-Killer | 🟡 statisch ✅ / Mobs ❌ | 50 % | 256 sichtbare Mobs × 8 Meshes = ~2048 Draw-Calls |
| 3 | Simulation-LOD & Swarm-Director | 🟡 3 Tiers, nur Frontier-Modus | 40 % | dormant friert nur `mesh.visible` ein, kein Out-of-core |
| 4 | Procedural Biome & Heightfield | 🟡 Heightfield ✅ / Biomes ❌ | 45 % | Heightfield ist **seed-los** (Hash-Konstanten hartkodiert) |
| 5 | Zero-GC Particles & VFX | 🟡 gepoolt, 342 Slots | 60 % | 1 `Color`-Alloc pro Partikel pro Frame; Decals fehlen komplett |
| 6 | Spatial 3D Audio & Soundscape | 🔴 | 25 % | Voice-Budget = 0; Feature-Flag `audio: false` per Default |
| 7 | Loot, Affix & Itemization | 🔴 | 20 % | Affix-Code existiert, ist aber **toter Code** |
| 8 | Hardware Occlusion & Visibility | 🔴 | 10 % | Kein HZB/Portal/BVH. Nur Gameplay-LOS (Anti-Snipe) |
| 9 | Fast-Canvas HUD & Diegetic UI | 🟡 DOM-HUD sauber gedrosselt | 35 % | Floating Combat Text **doppelt tot**, keine Minimap |
| 10 | Persistence & Delta-State | 🟡 IndexedDB da, Delta aus | 30 % | `forceFull = true`, Speichern zerstört Weltzustand |

**Gesamt: ~32 %** — ungleich verteilt und teilweise an den falschen Stellen.

---

## 2. Drei kritische Befunde (vor allem anderen)

### 2.1 Die Streaming-/Scale-Tests testen nicht die Engine

`npm run validate:streaming` und `validate:scale` sind grün — **aber per Konstruktion** (die Streaming-/Scale-Tests füttern Literal-Fixtures, nicht die Engine; siehe §2.1). Die Grün ist also keine Abdeckungs-Sicherheit.

- `test/client/runtime/StreamingStability.test.ts:2` — einziger Engine-Import ist `import type { RuntimeDeterminismTrace }`, ein reiner Typimport.
- `:36-158` — `LifecycleLeakDetector` und `OrphanedJobDetector` sind **innerhalb der Testdatei** definiert.
- `:169-187`, `:207-214` — Fixtures sind Literale: `{ chunkCount: 10, entityCount: 100, listenerCount: 50 }`.
- `test/client/runtime/ChunkChurnBenchmark.test.ts:83-122` — `DormantStateValidator` prüft `entity.serialized`, ein **Literal-Boolean im Fixture**. Im Engine-Code existiert keine Dormant-State-Serialisierung.
- `test/client/runtime/ScaleValidation.test.ts:15-196` — `FrameBudgetValidator`, `MemoryGrowthTracker`, `QueuePressureAnalyzer`, alle mit Literalen gefüttert.

→ Falsche Abdeckungs-Sicherheit. Vor Skalierungsarbeit korrigieren oder löschen.

### 2.2 Das Chunk-Streaming läuft genau einmal — beim Laden

- `TitanStreamingSystem.update()` hat genau einen Aufrufer: `TitanContentPipeline.update()` (`client/src/4-runtime/content/TitanContentPipeline.ts:187-198`).
- `TitanContentPipeline` steht **nicht** im Tick-Set von `EngineController.update()` (`client/src/1-kernel/core/EngineController.ts:379-442`).
- Es steht auch nicht in `RuntimeAuxiliaryAssembly` (`client/src/4-runtime/runtime/RuntimeAuxiliaryAssembly.ts:315-388`) — dort fehlen `titanContentPipeline`, `cullingSystem`, `spatialGridSystem`, `visibilitySystem`, `lightingSystem` komplett.
- `RuntimeSimulationDirector.update()` ist ein expliziter No-Op (`RuntimeSimulationDirector.ts:164-166`); die Chunk-Jobs tun nur Buch-keeping (`:435-447`).

**Ergebnis:** `loadRadiusCells` (konfiguriert auf `1`, `bootstrapClientRuntime.ts:942`) wird nach `setWorld()` nie wieder ausgewertet.

### 2.3 Culling ist global abgeschaltet

- `client/src/4-runtime/runtime/foundation/EngineBootstrapCore.ts:202` → `cullingSystem.setEnabled(false)`.
- `CullingSystem.registerForCulling()` (`client/src/2-systems/gameplay/systems/rendering/CullingSystem.ts:180`) setzt `object.frustumCulled = false` für **jedes** registrierte Objekt — überschreibt damit das korrekte `true` aus `AureliaInstancedProps.ts:237`.
- `CullingSystem.update()` (`:268-269`) → `if (!this.enabled) return;`

→ Frustum-Culling, das 420-m-Distanz-Culling (`AureliaInstancedProps.ts:249`) und der LOD-Pfad (`CullingSystem.ts:338-354`) sind **alle drei wirkungslos**. `VisibilitySystem` und `SpatialGridSystem.update()` werden ebenfalls nie getickt → die Entity→Zelle-Zuordnung friert nach dem ersten Frame ein.

---

## 3. Agent 1 — World Partition & Chunk Streaming

### Was existiert (Subsystem „Titan", Editor-Entity-Pfad)

| Element | Datei:Zeile | Wert |
|---|---|---|
| Streaming-System | `client/src/4-runtime/content/TitanStreamingSystem.ts:18` | `class TitanStreamingSystem` |
| Chunk-Registry | `TitanStreamingSystem.ts:19` | `Map<string, string[]>` = chunkId → entityIds |
| Update-Loop | `:45-51` | throttled via `this.timer += dt` |
| Radius-Berechnung | `:96-105` | **quadratische** Schleife, `floor(focus.x / cellSize)` |
| Load | `:131` | `this.chunkSerializer.loadChunk(...)` — **synchron** |
| Unload | `:178-218` | `streamingOut` → `prefabSystem.remove()` / `destroyEntity()` |
| Chunk-Serialisierung | `TitanChunkSerializer.ts:17-61` | bucketisiert nach Spatial-Zelle |
| Chunk-Deserialisierung | `TitanChunkSerializer.ts:63-65` | **kein Promise, kein Worker, kein IO** |
| Persistenz-Medium | `TitanContentPipeline.ts:515`, `:535` | **`localStorage`** (nicht IndexedDB) |
| Weltladen | `TitanContentPipeline.ts:674-774`, `:732` | `loadWorld()` → `setWorld()` |

### Parameter

| Parameter | Wert | Beleg |
|---|---|---|
| Chunk-/Zellgröße | **64 m × 64 m** | `EngineBootstrapCore.ts:205` → `new SpatialGridSystem({ cellSize: 64, verticalExtent: 320 })` |
| Load-Radius | **1 Zelle** | `bootstrapClientRuntime.ts:942` |
| Streaming-Intervall | **0,2 s (5 Hz)** | `bootstrapClientRuntime.ts:943` |
| Fenster | 3 × 3 = 9 Zellen = **192 m × 192 m** | `TitanStreamingSystem.ts:101-105` |
| Zellen für 1024-m-Welt | 16 × 16 = 256 | abgeleitet aus `EngineBootstrapCore.ts:205` |
| Deklariertes `chunkSize: 32` | **ungenutzt** | `builtinWorldProductionBundle.ts:244` — nirgends gelesen |

### Was fehlt
Kein async Load/Unload · kein Chunk-/Objekt-Pool · kein rotierender Ring-Buffer (es ist ein quadratisches `Set<string>`, das pro Durchlauf neu gebaut wird, `:99`) · keine Hysterese (kein loadIn/keep/unloadOut) · keine Lade-Priorisierung (`pendingTransitions` ist nur ein Zähler) · kein einziger Worker im ganzen Repo.

### Die 1024-m-Spielwelt ist nicht chunk-gestreamt
`buildAureliaFrontierWorld` baut die **gesamte** Welt in **einer** async-Funktion in **eine** `THREE.Group`:
- Terrain: `AureliaFrontierWorldBuilder.ts:301-306` — ein einziges `THREE.PlaneGeometry(1024, 1024, 256, 256)` = 65 536 Quads / **131 072 Dreiecke** in **einer** Draw-Call.
- „Chunking" existiert nur als Instancing-Batch-Grid: `AureliaInstancedProps.ts:22-23` → `REGION_GRID_SIZE = 3`, `REGION_SIZE = 1024/3` ≈ 341 m. Das ist Draw-Call-Batching, **kein** Streaming.
- ⚠️ `AureliaFrontierWorldBuilder.ts:1188` — `const CHUNK_SIZE = 120` ist **Build-Fortschritts-Batching für Collider**, keine Chunk-Größe.

---

## 4. Faktor-10-Rechnung (1024 m → 3200 m)

| Ressource | Heute | Bei 10× Fläche | Status |
|---|---|---|---|
| Terrain | 1 Mesh, 256² Seg., **131 072 Tris** | ~1,3 Mio Tris **in einem Mesh** | 🔴 OOM-Punkt |
| Nav-Grid | 2 m, 512² = **262 144 Zellen** | ~2,6 Mio Zellen | 🟡 braucht eigenes LOD |
| Instanzen | ~15 440 (5 200 Bäume, 900 Fels, 9 000 Foliage, 340 Rampart) | ~150 000 | 🟢 passt locker |
| Mobs | 85 (Summe aller `populationCap`) + 50/Pack | unkritisch | 🟢 |
| Chunk-Raster | 64 m → 16² = 256 Zellen | 50² = 2 500 Zellen | 🟢 |
| Entity-Cap | 10 000 | — | 🟡 |

**Hinweis:** 10× Fläche braucht nicht 10× Dichte. Ehrlicher Weg: Fläche 10×, aber Terrain + Props chunkweise streamen; Kollider/Nav-Mesh aus einem separaten, gröberen Grid.

### Welt-Hardzahlen (Aurelia Frontier)

| Eigenschaft | Wert | Beleg |
|---|---|---|
| Weltmaß | **1024 m × 1024 m** | `AureliaFrontierTerrain.ts:22` |
| Spielbar | **±496 m → 992 m × 992 m** | `:26` `AURELIA_PLAYABLE_HALF` |
| Meeresspiegel | −1,6 m | `:33` |
| Terrain-Auflösung | 256 × 256 = 4 m/Quad | `AureliaFrontierWorldBuilder.ts:62` |
| Nav-Grid | 2 m, 512 × 512 | `bootstrapClientRuntime.ts:646-650` |
| Regionen | 10 | `AureliaFrontierTerrain.ts:174-185` |
| Spawn-Zonen | 10 (`populationCap` 4–14, Summe 85) | `AureliaSpawnZones.ts:106-325` |
| Anker | 12 | `AureliaFrontierTerrain.ts:398-411` |
| Straßen-Segmente | 13 | `:153-172` |
| Bäume / Felsen / Foliage / Rampart | 5 200 / 900 / 9 000 / 340 | `AureliaFrontierWorldBuilder.ts:918, 956, 988, 882` |
| Entity-Cap | 10 000 | `EngineBootstrapCore.ts:185` |
| Netz-Relevanz-Radius | 64 m | `EngineBootstrapCore.ts:249` |

Weitere Maps sind deutlich kleiner: Flat Test Map 160 × 160 m, Default `WorldGround` 160 × 160 m, Minimal Arena 28 m, Horde Arena 48 m, Forest Arena 120 m, Default Arena 80 m.

---

## 5. Agent 4 — Procedural Biome & Heightfield

### Heightfield: vollständig, aber **seed-los**

`client/src/4-runtime/runtime/coordinators/AureliaFrontierTerrain.ts`

| Element | Zeile | Details |
|---|---|---|
| Integer-Hash | `:78-82` | `Math.imul`-basiert, feste Konstanten `374761393 / 668265263 / 1274126177` |
| Value Noise | `:84-96` | 4 Eck-Hashes, smoothstep-Interpolation |
| FBM | `:99-111` | Lacunarity 2,03, Gain 0,5 |
| Ridged Noise | `:114-127` | `1 - abs(n)`, quadriert, Lacunarity 2,11 |
| Höhenfunktion | `:227-289` `naturalHeight()` | 7 gestapelte Bänder |
| Authoritative Höhe | `:295-317` | naturalHeight + FLAT_ZONES + Straßkorridor |
| Wald-Dichte | `:334-346` | smoothstep × FBM-Clump × Settlement-Clearings |
| Begehbarkeit | `:354-359` | Ozean + Dickicht + Bounds |

Bänder: Rolling Lowlands · Stonecrag Spine (Norden, bis ~+44 m) · NW-Schulter · Sunward Downs (Süden) · Verdant Deep (Osten) · Ozean-Becken (Westen, bis −18 m) · Rand-Bollwerk (bis +26 m).

🔴 **Die gesamte Höhenfunktion ist eine hartkodierte Konstante.** `seededRandom(0xa17e11a)` existiert in `AureliaFrontierWorldBuilder.ts:206`, wird aber **nur für Prop-Scatter** verwendet.

**Fehlend:** Kein Simplex/Perlin, kein Voronoi/Worley, kein Domain-Warping, keine Erosion/Hydraulik, keine Flow-Maps.

### Biomes: drei inkompatible Systeme, null Übergänge

| System | Datei | Umfang |
|---|---|---|
| A — Spawn-Zonen-Labels | `AureliaSpawnZones.ts:17` | 6 Typen: `lowland, deepwood, shore, marsh, citadel, road`; 10 Zonen. Reine Metadaten, keine räumliche Region |
| B — Production-Bundle | `builtinWorldProductionBundle.ts:10-83` | 4 `BiomeRegionDefinition` mit Atmosphäre + gewichteter Spawn-Tabelle |
| C — Editor-BiomeSystem | `client/src/4-runtime/editor/tools/BiomeSystem.ts:20` | 6 Raum-Biome, Editor-only, vom World-Builder nie gelesen |

🔴 **Bug:** Keine der 4 Definitionen in B setzt `bounds`. `resolveBiomeAtPosition` (`TitanProductionQueryLayer.ts:41-45`) prüft `biome.bounds && pointInBounds(...)` — ohne `bounds` fällt der Test immer durch, und `:47-52` gibt immer `proceduralWorld.defaultBiomeId` zurück. **Die Biome-Auflösung ist faktisch konstant.**

Biom-Wechsel ist ein **harter Schnitt**: `TitanWorldProductionRuntime.ts:126-129` und `:376-394` — `if (biome.id !== activeBiomeId) setActiveBiome(...)`. Kein Blending, keine Übergangsbreite, kein Cross-Fade.

### Kein Poisson-Disc
Weder Poisson-Disc noch Bridson noch Dart-Throwing noch Blue-Noise im Repo. Stattdessen Rejection-Sampling (`AureliaFrontierWorldBuilder.ts:919-923, 957-962, 994-1000, 1083-1095`). Straßen handautorierte Polylinien (`:153-172`). Fluss handkodierte parametrische Sinus-Kurve (`:827-830`), 3 manuell platzierte Brücken (`:831-839`).

### Sky / Horizont
`AureliaFrontierWorldBuilder.ts:1213-1234`: 3 Lichter (Ambient, Hemisphere, Directional mit Schatten) + `scene.background = new THREE.Color(0x8fb5c8)` (flache Farbe, **kein** Skybox) + `THREE.FogExp2(0x77939d, 0.0026)`. Keine Wolken, kein Sky-Dome, keine ferne Bergkette. Alle 5 Atmosphären-Subsysteme werden mit `false` initialisiert (`EngineBootstrapCore.ts:149-155`) → `FogEffects`, `LightingEffects`, `PostProcessing`, `CameraEffects`, `RenderingEffects` werden nie instanziiert.

Day/Night ist die einzige echte Atmosphärenlogik: `AureliaEnvironmentController.ts` — `visibilityToFogDensity(v) = -Math.log(0.02)/v` (`:214-217`), Sichtweite aus Fog-Dichte und umgekehrt. Guter Ansatz.

---

## 6. Agent 2 — GPU Instancing & Draw-Calls

### Vorhanden

| Ort | Details |
|---|---|
| `AureliaInstancedProps.ts:206` | `new THREE.InstancedMesh(geo, mat, n)` — zentrales Props-Batching |
| `AureliaInstancedProps.ts:288` | Batch-Key `${regionId}:${name}:${geo.uuid}:${mat.uuid}` |
| `AureliaInstancedProps.ts:22-23` | `REGION_GRID_SIZE = 3` → 9 Sectors à ~341 m |
| `client/src/2d/SpriteBatch2D.ts:16-50` | `InstancedBufferGeometry` + 6 `InstancedBufferAttribute`, Capacity **4096** |
| `VFXMaker.ts:261` | `InstancedMesh` pro Emitter |

~5 200 Bäume allein (bis zu 20 800 Instanzen) kosten bei 9 Sectors und 4 Geo/Mat-Kombinationen **~36-72 Draw-Calls statt 20 800**. `SpriteBatch2D.getMetrics()` (`:134-140`) dokumentiert das explizit.

### Der zentrale Engpass: `EntityRenderer`

`client/src/2-systems/render/EntityRenderer.ts` erzeugt **ein `Object3D` pro Entity** (`:196-469`), ohne jede Instancing-Strategie. `createDummyPrefabObject` (`:651-733`) baut pro Boden-Mob:
- **8 Meshes**: body, head, leftEye, rightEye, leftLeg, rightLeg, leftArmMesh, rightArmMesh (`:668-717`) + 2 Pivot-Groups
- **7 Materialien** (4 davon `bodyMaterial.clone()`, `:690/694/703/713`)
- **7 neue BufferGeometries** (keine geteilten)

`maxMobs: 2048` (`FrontierContracts.ts:220`) ⇒ potenziell ~16 384 Draw-Calls. Real gedeckelt durch `MAX_VISIBLE = 256` (`FrontierVisibilitySystem.ts:129`) ⇒ **~2 048 Draw-Calls**. Das bleibt der mit Abstand größte Blockposten.

Dazu `EntityRenderer.ts:376-393`: pauschal `child.castShadow = true; child.receiveShadow = true;` für **jedes** Entity-Mesh — 256 Mobs × 8 Meshes = 2 048 Shadow-Caster in der 48-m-Ortho-Box.

### Fehlend
- Kein `BufferGeometryUtils.mergeGeometries`. `CullingSystem.batchStatic()` (`:211-264`) hat einen handgerollten Float32Array-Concatenator (`:239-244`), der nur `position`/`normal`/`uv` merged, den Index-Buffer verwirft und `tangent`/`skinIndex`/`color` droppt. **Keine Aufrufstelle gefunden.**
- Kein Distanz-LOD für Mobs.
- `frustumCulled = false` für alle registrierten Objekte (siehe 2.3).

### Licht — statisch exzellent, dynamisch unbegrenzt
- Statisch: exakt 3 Lichter, 1 Shadow-Caster. `Lights.ts:24-51` — `mapSize 2048²`, Ortho ±48 m, Sun folgt dem Spieler (`:101-124`).
- 🔴 **Kein Lichtbudget.** `LightingSystem.ts:137` (SpotLight) und `:150` (PointLight) defaulten `castShadow` auf **`true`**, `mapSize 1024²`. **Ein PointLight mit castShadow rendert einen Cube-Shadow-Map mit 6 Faces = 6 Extra-Passes pro Licht.** Das einzige Budget ist `applyDistanceCulling` (`:204-215`, `shadowCastDistance: 50`, `visibilityDistance: 100`).

### Occlusion
🔴 **Kein** Software-Occlusion-Culling, **keine** Hierarchical-Z-Buffer, **keine** Portaler, **kein** `three-mesh-bvh`.
`FrontierVisibilitySystem` macht eine DDA-Marsch-AABB-Prüfung — das ist **Gameplay-Antisnipe**, kein Renderer-Occlusion. Es maskiert Entities, nicht Fragmente. Ein verdecktes Haus wird weiter gerendert.

---

## 7. Agent 3 — Simulation-LOD & Swarm

### Drei unabhängige Taktungen

| Ebene | Distanz | Frequenz | Beleg |
|---|---|---|---|
| `active` | < 50 m | pro Frame (60 Hz) | `DummyEnemySpawnerEvaluator.ts:33` |
| `reduced` | 50–100 m | **5 Hz** + halbe Speed | `DummyEnemySpawnerEvaluator.ts:34`, `DummyEnemySystem.ts:524, 1096-1104` |
| `dormant` | > 100 m | **0 Hz** (eingefroren) | `DummyEnemySystem.ts:1071-1085` |
| Tier-Refresh | — | 4 Hz | `DummyEnemySystem.ts:525`, `updateSpatialTiers` `:1593-1622` |
| Pack/Crowd/Visibility-Sweep | — | 10 Hz | `AureliaFrontierRuntimeDirector.ts:59` |
| A*-Budget | — | max. **24 Searches/Frame** | `DummyEnemySystem.ts:476` |

🔴 `private spatialDormancyEnabled = false;` (`DummyEnemySystem.ts:510`) — nur im Frontier-Modus aktiviert (`AureliaFrontierRuntimeDirector.ts:1396`). **In allen anderen Modi laufen alle Mobs ungedrosselt bei 60 Hz.**

🔴 `dormant` schaltet nur `mesh.visible = false` (`:1083` → `setDummyMeshVisible` `:1624-1632`). Die volle `THREE.Group`, 7 Materialien, 8 Geometries und der Rapier-Rigidbody bleiben resident. **Kein Out-of-core-Pfad.**

### KI: vollständig
8 AI-States (`FrontierContracts.ts:331-367`) + separate Flug-State-Machine. Aggro-Token-Bucket (5 Tokens/Pack, Regen 3,0 s, `:229-230`) · Sentinel (2/Pack) · A* über 512² à 2 m mit Binär-Heap und Edge-Slide (`DummyEnemySystem.ts:1422-1453`) · Flinch (`FLINCH_SPEED_SCALE = 0.25`, `:415`, Rampe über 0,16 s) · asymmetrische Crowd-Separation (Deadzone 0,9, Clamp 0,45 m/Frame) · Leash 15 m / max. Chase 30 m (`:285`, `:299`) · 5 Rollen (SWARMER, TANK_BRUTE, RANGED_KITER, SUPPORT_SHAMAN, FLYING_HARASSER) · 3 Varianten.

### Datenlayout: Hybrid, überwiegend SoA
- ✅ `Float32Array` SoA double-buffered für Position/Velocity (`DummyEnemySystem.ts:1012-1014`, `publish()` `:1570`)
- ✅ 25 × Typed Arrays über 2048 Slots (`FrontierPackSystem.ts:289-391`)
- ❌ Nicht-KI-Metadaten in Heap-Objekten: `Map<EntityHandle, DummyEnemy>` (`DummyEnemySystem.ts:370`), 2799-Zeilen-Datei

### Agent-/Port-Architektur
`FrontierPackBridge implements DummyPackAiSurface` (`FrontierPackBridge.ts:85`), 9 Port-Methoden (`:127-219`). Sweep-Reihenfolge explizit dokumentiert (`:20-32`). Zusätzlich `FrontierArchetypeExtras` + `configureArchetypes` (`:53-58`, `:113-119`) und `FrontierPackSteerDelegate` (`FrontierPackSystem.ts:378`).

🔴 **`resolveFacingYaw` ist implementiert, aber nie verdrahtet** (`DummyEnemySystem.ts:532-538` — `DummyEnemyVisualSync` bekommt den Port nicht).

### Server-Autorität
🔴 **Die Mob-Simulation ist vollständig client-lokal.** Kein einziges Mob-Bit fließt über das Netz:
- `DummyEnemySystem.update()` hängt an den **Client**-`auxiliarySystems` (`RuntimeAuxiliaryAssembly.ts:352-357`)
- Snapshots enthalten **ausschließlich Spieler** (`NetworkSyncRuntime.ts:87-109`)
- Server hat keine Mob-KI — `AuthoritativeActorRuntime.ts` ist ein 198-Zeilen-Drive-by-Mover ohne State-Machine, Aggro, Pathfinding oder Leash
- Doku bestätigt es (`docs/AURELIA_FRONTIER_TECH_DEMO.md:204`)

### Kapazitätslimits (inkonsistent)
Kernel-Ceiling 65 536 (`KernelMovementIntegration.ts:77`) · `maxMobs` 2048 (`FrontierContracts.ts:220`) · `maxPacks` 64 · `MAX_PACK_MEMBERS` 512 · Zonen-Population gesamt **85** · Entity-Cap 10 000.

---

## 8. Agent 5 — Particles, VFX, Decals

### VFX: gut
`VFXMaker.ts` mit echtem Objekt-Pooling: `particles: ParticleState[]` vorallokiert (`:268-278`), `scratchMatrix`/`scratchQuaternion`/`scratchScale` als Felder (`:235-237`). 8 Presets, davon Mündungsfeuer (`:69`), Schuss-Impact (`:109`), Fireball-Impact (`:149`), Spirit-Impact (`:129`), Spawn-Burst (`:209`).

**Kapazität: 18+24+20+28+36+96+72+48 = 342 Partikel-Slots** gleichzeitig.

### Defekte
1. 🔴 `VFXMaker.ts:65` — `colorLerp` macht `a.clone().lerp(b, t)` = **eine `THREE.Color`-Allokation pro aktivem Partikel pro Frame**. Bei `ambientDust` (96 aktiv) = 96 Allokationen/Frame.
2. `VFXMaker.ts:371` — `particles.find(p => !p.active)` ist ein O(n)-Scan mit Closure-Allokation pro Spawn.
3. `VFXMaker.ts:263` — `mesh.frustumCulled = false` für jeden Emitter.
4. `VFXMaker.ts:399` — `camera.getWorldQuaternion` pro Partikel.

### Decals
🔴 **Komplett abwesend.** Kein `DecalGeometry`, keine Decal-Projektion, keine Blut-Spritzer, keine Einschusslöcher. `bulletImpactSpark` ist ein Partikel-Burst, kein Decal.

### Material/Textur
- `MaterialManager` (`MaterialManager.ts`): Textur-Registry (`:206`), Material-Cache (`:207`)
- 🔴 Cache ist wirkungslos: `createTerrainSplatMaterial` (`:274-309`) cached nach JSON-Key, gibt aber `cached.clone()` (`:284`) zurück → jeder Call erzeugt eine neue Materialinstanz
- 🔴 **Textur-Leak:** `MaterialManager.dispose()` (`:372-382`) macht `this.textures.clear()` **ohne** die Texturen zu `dispose()`en
- Kein 3D-Textur-Atlas, keine anormale anisotrope Filterung, keine LOD-Texturen
- `PostProcessing.ts` ist Dead Code: `setupEffects()` (`:94-97`) erzeugt ein Mesh, fügt es aber **bewusst nicht zur Szene hinzu** (`:99-101`); Filmkorn/Desaturation (`:23-28`) werden in keinem Shader verwendet
- ✅ `Proxy2DTexturePool` ist ein sauberer LRU-Pool; `FoliageCards3D.ts:16, 100-127` hat ordentliches Mipmapping

### Telemetrie
✅ `EngineDiagnostics.ts:64-68` misst Frame-Zeit, FPS, **Draw-Calls** (`renderer.info.render.calls`), `usedJSHeapSize`, Entity-Count. `DebugOverlay.ts:135-140` zeigt fps/frame/memory/entities/**draw calls** (F2). `CullingSystem.ts:280, 324-334` misst Cull-Timing.

🔴 Das **einzige** dokumentierte Render-Budget im ganzen Repo ist `cullPassWarnMs: 2.5` (`PerformanceBudgets.ts:8`) — und es wird **nirgends ausgewertet**. Keine Draw-Call-/Dreieck-/Licht-Budgets. `PerformanceMonitor.checkForRegressions` (`:177-198`) prüft **nur** `totalTTI`, nicht FPS oder Draw-Calls. `PerfLogger.ts:8` hat `PERF_DEBUG_ENABLED = false` und verwirft `tag`/`msg` (`:14, :18`).

✅ Wirksamer Fill-Budget: `PS1RenderingPipeline` skaliert intern auf 0,35 (STABLE/CAPTURE/RELEASE) bzw. 0,5 (DEV) bei `setPixelRatio(1)` (`:94`, `Renderer.ts:29-31`).

---

## 9. Agent 6 — Spatial 3D Audio

| Bereich | Status | Kernzahlen |
|---|---|---|
| Architektur | 🟡 | 3 Klassen: `AudioEngine.ts` (451 Z.), `GameAudioManager.ts` (621 Z.), `AudioSystem.ts` (197 Z.) |
| Voice-Budgeting | 🔴 | **Kein Limit, keine Priorisierung, kein Pooling** |
| Positionales Audio | 🟡 | HRTF-Panner vorhanden, Occlusion fehlt |
| Musik | 🔴 | 2 Tracks, 1 von 2 Levels, **0 Übergänge** |

### Kernbefunde
- 🔴 **Kein einziger Sample-Buffer wird je geladen.** `AudioEngine.preload()` (`:103-116`) wird nur aus `registerTrack`/`registerTrigger` aufgerufen, und dort nur unter `if (track.soundKey && track.soundUrl)`. Keine der 5 Definitionen (`GameAudioManager.ts:79-142`) setzt `soundUrl` → jeder `playAt()`-Aufruf trifft `if (!buffer) { console.warn(...); return null; }` (`:260-263`). Gesamter Audio-Output = **Oszillator-Pieps + Ambient-Drone**.
- ~~🔴 **Feature-Flag per Default AUS:** `FeatureManager.ts:54` → `audio: false`.~~ **Korrigiert:** Das stimmt nur für den Boot-Zustand. `GameLaunchCoordinator` ruft in jedem Startpfad `configureFeatures({ audio: true, ... })` auf (`:498`, `:618`, `:752`, `:1045`), nach einem Modusstart ist Audio also aktiv. Die Befunde zu fehlenden Samples und fehlendem Voice-Budget bleiben davon unberührt.
- 🔴 **Kein Voice-Budget.** `activeSounds: Map<string, SoundHandle>` (`AudioEngine.ts:80`) ist unbeschränkt. Jeder Call erzeugt frisch `OscillatorNode` + `GainNode` + `PannerNode` (`:349-352`). `updateFootsteps()` (`:469-484`) feuert **pro Entity alle 0,3 s** einen Oscillator ⇒ **3,3 × N Stimmen/s**.
- 🔴 **Reverb-Gain-Doppelung:** `panner.connect(catGain)` (`:301`) **und** `panner→dryGain(0.7)→catGain` (`:305`) ⇒ effektiver Dry-Pfad **1,7**.
- 🔴 **Node-Leak:** `handle.stop()` (`:317-322`) disconnectet `dryGain`/`wetGain` nicht. Da diese in der Kette hängen, werden sie nie GC'd.
- 🔴 `setFogDensity` (`:208`) und `setReverbMix` (`:211`) sind **toter Code** — nie verdrahtet.
- `EXAMPLE_AUDIO_TRIGGERS` (`:138-142`): 3 Trigger, **kein** `soundKey`.
- Tone.js: `hasToneJs()` immer `false` (nicht in `client/package.json:16-20`, kein Script-Tag in `index.html`) ⇒ `_playToneTrack()` (`:491-535`) ist toter Code. Der Header „Tone.js not detected" (`MainMenu.ts:782`) ist dauerhaft sichtbar.
- `MainMenu.openAudioScreen()` (`:775-797`) wird von **keinem** Menüeintrag aufgerufen — `buildRootMenu` (`:310-346`) enthält nur `multiplayer, play, settings, tools, exit`.
- `AudioPlugin`/`AudioService` (`4-runtime/runtime/AudioPlugin.ts:17-21`) emittieren `audio:play` — **kein Listener**. Der SDK-Pfad ist tot.
- `activeEmitterCount` ist dauerhaft 0 — **keines der 63 Prefabs** besitzt ein `audioEmitter`-Component.

### Was funktioniert
- `PannerNode` mit `panningModel='HRTF'`, `distanceModel='inverse'`, `refDistance=1`, `rolloffFactor=2` (`:284-288`, `:358-362`)
- Listener-Update pro Frame an die Kamera (`GameAudioManager.ts:459-467`, `RuntimeAuxiliaryAssembly.ts:1403-1404`)
- Prozeduraler `ConvolverNode` mit 1,5-s-Impuls (`:418-434`), dry 0,7 / wet 0,3
- `update()`-Intervalle werden von `RuntimeSimulationDirector.ts:63, 72, 81` auf 1/30 s, 1/20 s, 1/12 s skaliert

---

## 10. Agent 7 — Loot, Affix & Itemization

🔴 **Dies ist der billigste hohe Return im ganzen Set.** Der Affix-Code ist **fertig gebaut und nur nicht verdrahtet.**

### Zwei konkurrierende Item-Kataloge

| Katalog | Datei | Umfang |
|---|---|---|
| (a) GAS-Demo | `client/src/2-systems/gameplay/systems/gas/DataRegistry.ts` | 24 `ItemTemplate`, 27 `EffectTemplate`, 13 Affix-Effects, 8 Rarities (`CombatTypes.ts:296-300`), 5 Affix-Tiers |
| (b) Verdrahtet | `client/src/4-runtime/runtime/coordinators/AureliaEconomyService.ts:104-140` | 4 Vendor-Items, 1 Vendor, separate `AureliaAffixDef[]` mit ~16 Einträgen |

`DataRegistry.ts:1350-1359` deklariert (a) selbst als „ARCHITECTURE DEMO — purely documentary".

### Warum nichts davon ankommt
1. 🔴 `GASBridge.ts:271-275` — `createInstance()` rollt **immer** `rarity: 'Common'`, `level: 1`. `RARE_AFFIX_CHANCES.Common = 0` ⇒ **immer 0 Affixes**.
2. 🔴 `ItemTemplate.dropWeight` (`DataRegistry.ts:817`) und `dropQuantity` (`:818`) werden von **niemandem** gelesen ⇒ es existiert **keine Drop-Tabelle**.
3. 🔴 `ItemInstanceSystem.rollAffix()` existiert, wird aber von **keinem** Drop-Pfad aufgerufen. Bis zu 4 Affixes, 5 Tiers — toter Code.
4. 🔴 Epic-Elite-Chance ist fest auf `1.0` (kein Konfigurationsfeld).
5. 🔴 `InventoryDropContract.ts:22-44` (mit `dropRequestId`-Idempotenz) — totes Gerüst, von niemandem benutzt.

### Drop-Pfad
`client/src/2-systems/gameplay/systems/frontier/FrontierLootService.ts:108-150` — der **einzige** Pfad:
- Löst **nur für Elite-Champions** (`AureliaFrontierRuntimeDirector.ts:570-585`)
- Max. 3 Items, Auswahl über `dropPool`
- Vergibt **direkt in den Inventar-Container** via `addItemLocal` (`:591-625`)
- **Kein Welt-Objekt, kein Bodenobjekt, keine 3D-Lichtsäule.** `LootBeam`/`LightPillar` existieren NICHT.
- Nicht-Eliten droppen **nichts** außer Gold (`AureliaVendorHUD.ts:60-65` → `economy.grantKillReward`)

`PickupComponent.ts`/`PickupSystem.ts` handhaben ausschließlich Medkit + Schrot aus statischen Prefabs — nie Items aus Drops.

### Inventar
- Grid **10 × 8 = 80 Slots** (`InventoryGridManager.ts:41`, `defineDefaults()` ab `:365`), 13 Start-Items (`:365-380`)
- 5 Waffen-Rezepte + Heiltrank/Plünderkiste/Alchemie (`InventorySystem.ts:384-443`)
- Frontier-Upgrade **+1 bis +12** via `WeaponSystem.setEnhancement`, datengetrieben über `WeaponStatCalculator` + 5 Rezepte in `WeaponContracts`
- 🔴 **Zwei nicht synchronisierte Stores:** `InventoryGridManager` (offline) vs `InventorySystem` (ECS-`PlayerInventoryComponent`, servergesynct). `InventorySystem.quickSwap` (`:243-300`) liest aus dem ECS-Store, Grid-Operationen laufen über `InventoryGridManager`. Keine Synchronisation.

---

## 11. Agent 8 — Hardware Occlusion
Siehe Abschnitt 6. 🔴 Kein HZB, kein Portal, kein BVH, kein Raycast gegen Geometrie.

---

## 12. Agent 9 — Fast-Canvas HUD

### Was existiert
Drei unabhängige DOM-Bäume, alle via `Object.assign(el.style, ...)` — kein React, kein CSS-File, kein Framework.

**`HUDSystem.ts`** (1334 Z., ~27 persistente Knoten in `_buildDOM()` `:459-712`): root, Atmosphere-Overlay, Damage-Vignette, Crosshair, HealthArea, Archetype-Badge, HealthBar + Fill, ShieldBar + Fill, HealthText, AmmoArea, Waffenname, Ammo, „RELOADING…", Debug-Overlay, Spielerliste, RuntimePanelHost, Notification, PlayLayer, Round-Timer, RoundInfo, EnemyInfo, Editor-Badge, Spectator-Banner, TeamBar.

**`ToolbarSystem.ts`** (648 Z.): 5 Slots à 52 px, Slot 0 für PhysGun reserviert (`:24-27`), Cooldown-Balken (`:546-569`), 26 DOM-Knoten.

**Frontier-spezifisch:** `FrontierJobHUD` (230 Z.), `AureliaVendorHUD` (291 Z.), `Scoreboard` (254 Z.), `DebugOverlay` (291 Z.), `InGameModePanel` (276 Z.), `AureliaCompassHUD` (199 Z., 9 Cardinal-Marker + POI, nur Frontier-Modus).

**`HitFeedback.ts`** (503 Z., 11 Knoten): Schadens-Popup (`:463-479`), Hit-Marker (`:339-362`), Kill-Banner (`:443-461`), 4 Richtungsschadens-Indikatoren (`:377-423`), Todes-Overlay, Screen-Shake (`:264-298`).

✅ Throttling ist ordentlich: `HUDSystem.update` (`:361-399`) drosselt Gameplay auf **0,1 s**, Debug auf 0,25 s.

### Was fehlt
- 🔴 **Floating Combat Text doppelt tot.** `DamageNumberUISystem` (189 Z.) bekommt `document.getElementById('canvas')` (`KernelMovementIntegration.ts:133-134`) — das ist der **WebGL**-Canvas, `getContext('2d')` liefert dort `null`, `render()` (`:128`) bricht sofort ab. Und `update()`/`render()` werden von nirgends aufgerufen.
- 🔴 **Minimap fehlt komplett.** Kein Minimap-Modul, kein 2D-Canvas-Map-Renderer.
- 🔴 **Mana-Leiste fehlt.** `_updateHealth` (`:716-762`) liest ausschließlich `hp`/`maxHp`/`shield`/`maxShield`.
- 🔴 **Kein OffscreenCanvas, kein 2D-Canvas-Overlay, kein Ringpuffer** für Textpartikel. Das einzige echte 2D-Canvas ist `UI2DSystem` (`2d/UI2DSystem.ts:26-28`, 512×256, CanvasTexture) — redundant zum DOM-HUD, hat aber Dirty-Flag (`:37`, `:117-131`) und 0,125-s-Redraw-Intervall im Nicht-DEV-Modus (`:134-140`).
- 🔴 **Layout-Thrashing-Ausnahmen:** `setPlayerList` (`:421-427`) baut per `innerHTML = players.map(...).join('')` bei jedem Sync komplett neu auf (Template-Interpolation ⇒ Injection-Risiko bei serverseitigen Namen). `ToolbarSystem._renderCells()` (`:588-647`) schreibt ~25 Inline-Style-Properties pro Aufruf.
- 🔴 `ToolbarSystem.update()` (`:124-127`) ist **nirgends registriert** ⇒ der Fireball-Cooldown-Balken friert während der Abklingzeit ein.
- i18n **fehlt** (keine Locale-Dateien, keine `t()`-Helper). 3 redundante Lautstärkepfade (`GameAudioManager.mixer`, `SettingsPanel`, `AudioPlugin`). Accessibility minimal (keine `aria-*`, kein Reduced-Motion-Gate).

---

## 13. Agent 10 — Persistence & Delta-State

### Vorhanden
`client/src/4-runtime/runtime/LevelPersistenceService.ts` — IndexedDB `engine_level_saves`, `schemaVersion = 2`, 8 Felder/Record: `zoneRegistry`, `waypoints`, `chests`, `playerTransform`, `clearedPacks`, `crates`, `placedObjects`, `metadata`. Welt-Meshes als **Vollbild-Snapshot** via `TitanChunkSerializer`.

🔴 `saveRecord()` (`:441-470`) ruft vor dem Write `resetSessionState()`, `clearPosition()`, `resetAlchemy()`, `resetJobs()` auf — **ein Speichervorgang ist ein Session-Reset mit Nebeneffekt.**

🔴 **Nicht persistiert:** Inventar (beide Stores), Gold, Waffen-Enhancement-Level, Vendor-Bestände, Elite-/Spawn-Zustand (außer `clearedPacks`).

🔴 `client/src/1-kernel/core/SaveLoadManager.ts:8-18` — eigener Kopfkommentar deklariert **Feature-Freeze / Deprecated** (localStorage, 5 Keys, 1 v1-Slot, kein Migrationspfad).

🔴 Server-`InventoryManager` = In-Memory-`Map` mit `evict(playerId)` bei Disconnect (`server/src/index.ts:765`). **Inventar überlebt keinen Reconnect.** `prisma/schema.prisma` hat **kein** Item-/Inventar-/Loot-Modell.

### Delta-Snapshots: implementiert, aber deaktiviert
`server/src/snapshot/SnapshotBroadcast.ts:394-461` — vollständige `computeDelta`-Implementierung (23 verglichene Felder, Positions-Epsilon 0,001). Deaktiviert durch `const forceFull = true;` in `:158`. Jeder Snapshot ist ein **Full-Snapshot**, 60 Hz (`GameSession.ts:124`). Die Delta-Statistikfelder (`lastDeltaEntities`, `averageDeltaEntities`) sind durch `forceFull` stumm.

### Determinismus
- `RuntimeDeterminismTrace` ist **rein clientseitig**; Digest ist FNV-1a über CPU-Jobreihenfolge, nicht über Spielzustand.
- `KernelStateHash.computeKernelHash` (CRC32 über 5 Kernel-Arrays, `KernelStateHash.ts:45-65`) wird vom Server **nirgends** validiert — die Selbstbeschreibung "server sends hash, client validates" (`:8-9`) trifft nicht zu.
- `FrontierLootService.getCapabilities().deterministic = false` (`:120`), `FrontierJobSystem` `deterministic: false` (`:160`).
- 🔴 `INVENTORY_EQUIP` toggelt nur ein `equipped`-Flag (`server/src/index.ts:738-747`) — die Stats-Wirkung läuft komplett clientseitig.

---

## 14. Empfohlene Reihenfolge

### Phase 0 — Fundament wieder verlöten (~halber Tag, blockiert alles Weitere)

> Jeder Punkt ist **erst selbst zu verifizieren** — die zugrunde liegenden Bug-Meldungen stammen aus Abschnitt 15 und sind ungeprüft. Punkte 1, 2 und 5 haben zusätzlich Zitate hinter dem Dateiende und brauchen zwingend eine Nachprüfung an der echten Stelle.

1. `forceFull = true` raus (`SnapshotBroadcast.ts:158`) — sonst ist Agent 10 wertlos
2. `saveRecord()` soll Weltzustand nicht zerstören — **angegebene Stelle `LevelPersistenceService.ts:441-470` existiert nicht** (Datei hat 299 Zeilen), echten Save-Pfad suchen
3. `CullingSystem.setEnabled(false)` + `frustumCulled = false` in `registerForCulling` (`:180`)
4. `TitanContentPipeline` in den EngineController-Tick (`EngineController.ts:379-442`)
5. Item-Erzeugung darf nicht hart auf Common/1 rollen — **angegebene Stelle `GASBridge.ts:271-275` existiert nicht**; realer Pfad ist `ItemInstanceSystem.createInstance`, aufgerufen aus `GASBridge.ts:131`
6. ~~`FeatureManager.ts:54` `audio: false` aktivieren~~ — **gestrichen**, unwirksam: `configureFeatures({ audio: true })` läuft in jedem Startpfad
7. **Die 3 grünen Streaming-Tests wegwerfen oder ehrlich machen** — sie sind aktive Fehlversicherung

### Phase 1 — Agent 7 (Loot)
Drop-Tabellen aus `dropWeight`/`dropQuantity` speisen · `createInstance()` parametriseren · Welt-Drop-Entity + `LootBeam`/Lichtsäule · Affix-Roll an den Drop-Pfad hängen · Gold-Doppelvergabe fixen (`AureliaVendorHUD.ts:60-65` + `AureliaFrontierRuntimeDirector.ts:595-601` zahlen denselben Elite-Kill doppelt) · `InventoryDropContract` verdrahten.

Begründung: kein Feature-Bau, sondern ein Verdrahtungs-Job. Die Frontier-Upgrades (+1 bis +12) existieren bereits und haben **keinen Sinnes-Zufluss**. Höchster Return pro Stunde im gesamten Set.

### Phase 2 — Agent 1 (Chunking)
Terrain in 128-m-Chunks statt einem 131k-Tri-Mesh · Ring mit **Hysterese** (loadIn / keep / unloadOut) · Seed in `AureliaFrontierTerrain` · Kollider/Nav-Mesh in ein separates, gröberes Grid.

Das gestaged Build-Muster mit `yieldToFrame` existiert bereits in `GameLaunchCoordinator.ts:768-774` — das Muster für chunkweises Nachladen ist erprobt.

### Phase 3 — Mob-Instancing & Lichtbudget
`EntityRenderer.createDummyPrefabObject` (`:651-733`) auf geteilte Geometrien/Materialien umstellen · `castShadow` pauschal entfernen (`EntityRenderer.ts:376-393`) · Lichtbudget in `LightingSystem` einführen.

### Zurückgestellt
- **Agent 8 (Occlusion):** Three.js hat keine eingebaute Lösung, bräuchte `three-mesh-bvh` oder Portaler. Bei 1 km² geringer Ertrag; erst nach Phase 2 neu bewerten.
- **Agent 6 (Audio):** kein eigener Agent. Der Schmerz liegt nicht am Flag (`audio` wird bei jedem Start aktiviert), sondern daran, dass **kein einziger Sample-Buffer je geladen wird** (`AudioEngine.preload` unerreichbar, weil keine Definition `soundUrl` setzt) und **kein Voice-Budget existiert**. Beides ist Verdrahtung, nicht Architektur.

---

## 15. Bugs (UNVERIFIZIERT — vor Nutzung selbst prüfen)

> ⚠️ **Diese Tabelle ist eine ungeprüfte Recherche-Liste, keine geprüfte Fehlerliste.** Drei Stichproben waren falsch (siehe Warnung am Dokumentanfang). Die als *„Fehlmeldung — entfernt"* markierten Zeilen sind widerlegt. Alle übrigen Zeilen sind ungeprüft und können ebenso falsch attribuiert sein.

| # | Befund | Datei:Zeile | Status |
|---|---|---|---|
| — | ~~`PreloadingStrategy.ts` ohne `import`-Anweisung~~ | — | **Fehlmeldung — entfernt.** `client/src/global.d.ts:36` deklariert `declare var Engine` global; kein Import nötig. |
| — | ~~`TitanChunkSerializer.ts:37` nutzt `Engine` ohne Import~~ | — | **Fehlmeldung — entfernt.** Siehe oben. Datei gelesen, nur 66 Zeilen, alle Importe typseitig. |
| — | ~~`GASBridge` erzwingt `rarity:'Common', level:1`~~ | — | **Falsch attribuiert.** `GASBridge` hat keine `createInstance`-Methode; sie delegiert an `ItemInstanceSystem.createInstance` (`GASBridge.ts:131`). Ob dort hart gerollt wird, ist **offen**. |
| 1 | `ProceduralLevel.ts:142` — `Engine` nicht importiert ⇒ ReferenceError | toter Code, aber latent | ungeprüft (gleicher Global-Mechanismus macht es *wahrscheinlich* falsch) |
| 4 | `resolveFacingYaw` implementiert, aber nie verdrahtet | `DummyEnemySystem.ts:532-538` | ungeprüft |
| 5 | 24-m-Anti-Sniping-Maske für alle Mobs in 50 m wirkungslos (Write-Konflikt: 60-Hz-Writer schlägt 10-Hz-Writer) | `FrontierVisibilitySystem.ts:365` vs `DummyEnemySystem.ts:1175` | ungeprüft |
| 6 | `spawnArmy` ignoriert das Options-Argument ⇒ Headless-Stresstest stillschweigend kaputt | `DummyEnemySystem.ts:2030-2034` vs `AdminPanelController.ts:969` | ungeprüft |
| 7 | `hydrateArmyVisuals` existiert nicht, wird aber aufgerufen | `AdminPanelController.ts:1011`/`:1022` | ungeprüft |
| 8 | Gold-Doppelvergabe bei Elite-Kills | `AureliaVendorHUD.ts:60-65` + `AureliaFrontierRuntimeDirector.ts:595-601` | ungeprüft |
| 9 | `authorityRole` wird nie gesetzt ⇒ autoritative Mutationen auf dem Client No-Op | `TitanWorldProductionRuntime.ts:1029-1031` | ungeprüft |
| 10 | `createProceduralPrefabEntity` setzt `y: 0` — prozedurale Chunks auf Meeresspiegel statt Höhenfeld | `TitanWorldProductionRuntime.ts:1305` | ungeprüft |
| 11 | Unbedingtes `console.log` im Melee-Hot-Path inkl. Mojibake | `DummyEnemySystem.ts:1541` | ungeprüft |
| 12 | `getActiveDummies()` allokiert 2 × N pro Aufruf, auch pro Damage-Event mit linearem Scan | `DummyEnemySystem.ts:2003-2005` | ungeprüft |
| 13 | Volle Entity-Array-Allokation + O(N)-Scan pro Frame für die Spielerposition | `DummyEnemySystem.ts:1022` | ungeprüft |
| 14 | Doku-Drift: Doku sagt „Twelve persistent enemy population zones", real 10 | `docs/AURELIA_FRONTIER_TECH_DEMO.md:56` | ungeprüft |

---

## 16. Gefixt

| Datum | Änderung | Beleg |
|---|---|---|
| 2026-09-28 | `resolveLocalCameraMode()` liest jetzt controller-eigenen Spielmodus statt `engineGameModes.getActiveName()` — behebt `game-mode-system-authority-read` in `validate:authority` | `ClientWorldRuntimeCoordinator.ts:1186` |

Verhaltensneutral: `GameModeSystem.getActiveName()` ist nur ein Spiegel — `activate()` wirft absichtlich (`GameModeSystem.ts:257-259`), gesetzt wird ausschließlich über `syncFromController()` aus `EngineController.setGameMode()`. Beide Wege lesen denselben String.

### Zusätzlich verifizierte Fakten (aus dieser Prüfung)

| Fakt | Beleg |
|---|---|
| `Engine` ist absichtlich ein **Global** — `declare var Engine: EngineGlobal` | `client/src/global.d.ts:36` |
| `configureFeatures({ audio: true })` wird in **jedem** Startpfad aufgerufen ⇒ Audio ist nach einem Modusstart aktiv, nur der Boot-Zustand ist stumm | `GameLaunchCoordinator.ts:498`, `:618`, `:752`, `:1045` |
| `client/tsconfig.json` setzt **weder** `noUnusedLocals` **noch** `noUnusedParameters` — verwaiste private Felder fallen nicht auf | `client/tsconfig.json:2-30` |
| Der Authority-Validator ist selbst korrekt: er prüft per Regex gegen geschützte State-Pfade und lässt `EngineController` als einzigem Schreiber zu | `scripts/validate-authority-enforcement.mjs:52-124` |
