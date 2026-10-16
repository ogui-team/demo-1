# Session Handover — 2026-10-05

Vorgänger: Punkte 17, 2, 8/27, 3+4 der `docs/SCALE_AUDIT_30_POINTS.md`, plus die zweite
Mob-Population. Alles noch **uncommittet** außer den Punkt-17-Teilen (die sind in `cda53f6`).

---

## 1. Was heute gebaut wurde

### Punkt 17 — Server-Fog-of-War (geschlossen, committet in `cda53f6`)

`server/src/snapshot/ServerVisibility.ts` — Raycast gegen die bereits vorhandene
Frontier-Geometrie (`CollisionAuthoritySystem.raycast`, das `getAureliaStructureColliders()`
als Sicht-Geometrie trägt), plus ein 1500-ms-Latch in `VisibilityMemory`.

**Die Ursache war keine fehlende Fähigkeit, sondern eine überkorrigierte Regel:**
`shouldInclude = isPlayerEntity || isEntityRelevantToPlayer(...)` ließ jedes Spieler-Entity die
Distanzprüfung überspringen — behoben für einen anderen Bug (Spieler in verschiedenen Zonen wurden
auf 1024 m nie repliziert). Sichtbarkeit war nie das Problem, es fehlte die zweite Bedingung.

Drei Dinge, die beim Wiederaufnehmen leicht falsch gemacht werden:

- **Default ist AN**, Kill-Switch `SERVER_VISIBILITY=0`. Ein Sicherheitsfix, der default aus ist,
  ist ein Fix, der nie ausgeliefert wird.
- **Kein Raycast-Filter pro Tick.** Abwesenheit ist im Snapshot nicht ausdrückbar;
  `ReplicationSystem.applySnapshots` erntet jede Entity, die im Payload fehlt. Ein pro Tick
  gefiltertes Spieler-Entity wird gelöscht und neu erzeugt — 60-mal pro Sekunde ein Aufblitzen.
- **Mobs sind NICHT drin.** Die fahren auf `FrontierPackSnapshot` mit eigener Mitgliedschaftslogik.
  Ein Mob, dessen `h` schon unterdrückt wurde, käme beim Empfänger mit Default-HP zurück.

Belege: `test/server/ServerVisibility.test.ts` (18), `test/server/ServerVisibilityWiring.test.ts` (7).
Beide mutationsgeprüft.

### Punkt 2 — `SimulationKernel`-Platzhalterfeld (geschlossen)

`interpolationSystem = { interpolate: () => {} }` behauptete eine Integration, die es nicht gab —
und der einzige Leser rief `.update()` darauf auf. Das Feld ist weg; der Port sitzt jetzt auf dem
Verbraucher (`EntityRenderer.setInterpolationSystem`, `null` = ehrlicher heutiger Zustand).
Beleg: `test/client/render/EntityRenderer.interpolationPort.test.ts`, prüft **auch, dass das Feld
weg ist**.

### Punkt 8/27 — geklärt, nicht geschlossen

`requestSeed` hat null Aufrufer, und es ist **keine vergessene Aufrufstelle**: `createChunkNoiseStream`
hat null Aufrufer, und in `TerrainChunkPool`/`TerrainChunkStore`/`StreamedTerrain` kommt `seed`
null Mal vor. Das gestreamte Terrain wird aus Geometrie gespeist. Es gibt keinen Generator, in den
ein Sektions-Seed hineingeht.

**Es wurde bewusst kein Aufrufer geschrieben** — ein `requestSeed` im Terrain-Scheduler hätte
kompiliert und den richtigen Seed geliefert und die Audit-Zeile "erledigt" wahr gemacht, bei einer
Engine, die einen Worker eine Zahl berechnen lässt, die keinen Weltinhalt ändert.
Dokumentiert in `docs/UNWIRED_PRIMITIVES.md`, Tripwire in `test/core/gpu/UnwiredPrimitives.test.ts`
— mit Positivkontrolle, die beim ersten Lauf einen eigenen kaputten Scanner fing.

### Punkte 3+4 — Frontier-Mobs sind keine Würfel mehr (uncommittet)

Die Ursache war ein **Datenmodell-Problem**, kein Performance-Problem: `renderData` hatte kein Feld
für einen Prefab-Namen, also hatte der Renderer nichts als ein `BoxGeometry` zu greifen. Der Vertrag
trägt jetzt `visualPrefab: string | null` — einen **Namen**, nicht den Körper.

Vier Tier, vier Gegner, nach Silhouettenhöhe gewählt. Composite-Builder jetzt einmal in
`client/src/2-systems/render/CompositeMeshBuilder.ts`, `EntityRenderer` delegiert dorthin
(zuvor wäre es `duplicate-mapping-ownership` gewesen).

Zusätzlich: `spawnDummy` war nicht gesperrt. Das Multiplayer-Gate saß nur im
`DummyEnemySpawnerEvaluator`; `spawnFlyingMask`, `spawnRandomDummy` und direkte Aufrufer kamen
durch. Sperre sitzt jetzt am Eingang.

Beleg: `test/client/FrontierPackMobVisuals.test.ts` (15), `test/client/gameplay/DummyEnemySpawnGate.test.ts` (4).

---

## 2. Was als Nächstes dran ist

### Zuerst: messen, nicht bauen

Die Mobs sind noch nie im Browser gesehen worden. `npm run dev:client`, Multiplayer-Session auf
`aurelia_frontier`, prüfen:

- Sind die Mobs Composite-Körper oder sieht man immer noch Würfel?
- Stehen sie auf dem Boden?
- Ist die Tier-Ordnung über die Silhouette lesbar (klein/aufrecht/breit/massiv)?

### Die offene Rechnung

**Mobs bewegen sich nicht.** Die Composite-Teile tragen `animation: 'wiggle' | 'float'` und
`buildCompositeObject` legt eine innere Gruppe an, um sie zu tragen — aber nichts treibt sie an.
`CompositeMeshBuilder` hat dafür schon die richtige Form (`compositeMotionGroup`,
`compositeSpin`, `compositeBob`). Das ist die erste offene Arbeit an den Mobs, und sie braucht
eine Messung: pro Frame über alle Parts eines Mobs zu laufen ist bei 170 Mobs der teuerste
denkbare Ansatz. `InstancedMesh` pro Part wäre die Alternative und ist zugleich Punkt 3.

### Punkt 3 selbst

`InstancedMesh` pro Archetyp + `setMatrixAt` im Sync. **Geringe Priorität** — 170 Draw Calls für die
gesamte Mob-Bevölkerung, das Frame ist zu 99 % GPU-bound bei 1,1 fps
(`docs/BASELINE_FLYTHROUGH_TRIANGLES.md`). Wird erst relevant, wenn Punkt 4 zieht.

### Punkt 4 — bleibt vertagt

Auslöser steht im Audit: *sobald ein echtes Prefab existiert*. Es gibt keine Modelldateien im
Repo, und die `enemy_*`-Prefabs sind prozedurale Boxen/Kugeln/Kegel.

---

## 3. Fallen, die heute Geld gekostet haben

Jede ist inzwischen durch einen Test oder eine Regel abgedeckt — aber die **Muster** sind es, die
zählen.

- **Eine Regel, die ein Feld belegt, das nichts tut.** `{ interpolate: () => {} }` war kein No-Op,
  sondern hätte beim ersten Kontakt geworfen, weil der Leser `.update()` aufrief.
- **Vergleichen nach dem Überschreiben.** `existing.archetypeId = mob.archetypeId` und *dann*
  vergleichen vergleicht mit sich selbst. Ein rekylklter Slot behielt den Körper des Vorgängers.
- **Eine Skalierung, die die Position nicht skaliert.** Die Root-Skalierung greift auf die innere
  Gruppe, aber nicht auf die Root-Position. Ein Versatz auf der Root ist ohnehin im nächsten Frame
  weg, weil `present()` sie aus dem Snapshot überschreibt. Deshalb: Füße sanken erst 7,6 cm, dann
  3,9 cm.
- **Ein Test, der nichts prüft.** Der „heilt zurück"-Test verglich volle Gesundheit mit voller
  Gesundheit und war grün, während `applyDamageTint` gar nicht mehr aufgerufen wurde. Er prüft
  jetzt zuerst, dass der Mob überhaupt Schaden genommen hat.
- **Ein Fallback, der das Symptom reproduziert.** Ein Prefab-Name, der nicht auflösbar ist,
  degradiert zu genau dem Würfel, den die Änderung beseitigt. Deshalb: `console.error`, nicht
  stumm.

---

## 4. Zustand des Baums — vor dem Commit lesen

Der Baum war den ganzen Tag **dirty mit fremder Arbeit**. Diese Dateien sind **nicht von mir**:

```
client/src/4-runtime/runtime/GameLaunchCoordinator.ts   ← type-check rot
client/src/2-systems/gameplay/systems/interaction/InteractionManager.ts
client/src/3-network/network/MultiplayerClient.ts
client/src/2-systems/editor/admin/AdminVisualizer.ts
server/src/auth/request-auth.ts                          ← OAuth-Flake-Quelle
test/server/GuestIdentity.test.ts, test/server/JoinHandshakeFromClientModule.test.ts
test/client/engine/ui/LobbyHasNoAltarPicker.test.ts, …RespawnAltitude.test.ts, …
```

Nur diese Dateien gehören zur heutigen Arbeit:

```
packages/shared-contracts/src/gameplay/frontier-pack.ts
client/src/2-systems/render/CompositeMeshBuilder.ts        (neu)
client/src/2-systems/render/EntityRenderer.ts
client/src/2-systems/gameplay/systems/frontier/FrontierPackPresenter.ts
client/src/2-systems/gameplay/systems/spawning/DummyEnemySystem.ts
client/src/1-kernel/core/kernel/SimulationKernel.ts
docs/SCALE_AUDIT_30_POINTS.md
docs/UNWIRED_PRIMITIVES.md
test/client/FrontierPackMobVisuals.test.ts                (neu)
test/client/gameplay/DummyEnemySpawnGate.test.ts          (neu)
test/client/FrontierPackPresenter.test.ts
test/core/gpu/UnwiredPrimitives.test.ts
test/client/render/EntityRenderer.interpolationPort.test.ts (neu)
server/src/snapshot/ServerVisibility.ts                   (neu, committet)
test/server/ServerVisibility.test.ts, ServerVisibilityWiring.test.ts (neu, committet)
```

`git add` also deshalb **nicht** `git add -A`.

---

## 5. Bekannte, nicht-meine Störungen

| Symptom | Ursache |
|---|---|
| `type-check` rot an `GameLaunchCoordinator.ts:547` (`getRenderOriginShift`) | parallele Session, in Arbeit |
| 3 OAuth-Tests fallen im Gesamtlauf, isoliert 15/15 grün | Test-Pollution, `server/src/auth/request-auth.ts` gehört der Parallel-Session |
| `validate:architecture` schlägt an der Domain-Leakage-Ratchet an | 6 Client-Dateien der Parallel-Session; Layer-Grenzen selbst: 0 Violations |
| `validate:doctrine` 24 Warnungen | alle vorbestehend, keine in den heutigen Dateien |

---

## 6. Wenn heute noch etwas gebaut wird

Die Regel aus §3, die am häufigsten getroffen hat: **bevor eine Zeile Produktivcode geändert wird,
der Aufrufpfad bis zum Blatt verfolgen.** Alle drei der großen Funde von heute — der
Platzhalter, das ungerasterte `SimulationKernel`-Feld, das fehlende Gate in `spawnDummy` — waren
an ihrer Fundstelle **korrekt lesbar**. Sie waren es nur nicht in dem Sinne „benutzt".

Und: ein Test, der die neue Fähigkeit nicht benennt, ist schlimmer als keiner. Der
Recycling-Vergleich hat zwei Tests fallen lassen; die Skalierung einen; die gelöschte
`applyDamageTint`-Zeile keinen — bis der Test so umgebaut wurde, dass er die Zwischenzustände
beobachtet.

---

## 7. Nachtrag 2026-10-09 — Soulstone-Panel fertig, Model-Bundle verdrahtet

Die drei OpenCode-Agenten hatten angefangen und nicht zu Ende geführt:

- **`tropical_dark_fantasy_bundle.ts`** (169 unique Modelle) war im Baum, aber nirgends
  verdrahtet und nicht compilierbar: `enemyMesh` fehlte in `shared.ts` (jetzt dort —
  Phong + schwarzes Emissive, die Hit-Flash-Konvention von
  `EntityRenderer.createDummyPrefabObject`), zwei Modelle waren doppelt gebaut und doppelt
  registriert (Skull Collector, Cup-Hilt Rapier — je eine Generation entfernt), und
  `registerAllTropicalDarkFantasyModels` hatte keinen Aufrufer. Jetzt wired in
  `registerBuiltinModelAssets()` — table-driven, first-wins gegen die drei kollidierenden
  Keys (`model_weapon_shotgun`, `model_tome_dark`, `model_pillar_gothic`), die index.ts
  vorher registriert.
- **Director Soulstone-Wiring:** `getInventory()` gibt einen `GridInventory`-Record zurück,
  kein Array (`.items`); der Cooldown-Callback rief ein nicht-existentes
  `getSoulstoneLedger` auf dem Coordinator. Stattdessen optionaler Config-Port
  `soulstoneCooldownRemainingMs(playerId, stationId)` — das Use-Ledger ist Server-Zustand
  hinter einem Endpoint, den `FrontierSoulstone.ts` als bewusst nächsten Schritt
  dokumentiert; der Port ist sein Wiring-Punkt, bis er existiert.
- **`SoulstoneStationUI.test.ts`:** 5/18 fielen, die UI selbst war korrekt. Drei echte
  Test-Bugs: Fuse-Test erwartete GUARANTEED ohne Ziel-Slot-Platzierung; 
  `not.toContain('Soulstone')` war gegen den Stationsnamen „Crownspire Soulstone" selbst
  unerfüllbar (jetzt Slot-spezifisch); die Shard-Zeile rendert `Tempering Shard×4`, der
  `find` matchte auf exaktem textContent und griff nie. Die zwei übrigen fielen nur durch
  die Kaskade: ein failender Test disposiert nie, sein Panel samt `stopImmediatePropagation`-
  KeyHandler bleibt auf `window`. 18/18 grün.

**Beweis:** `tsc --noEmit` (client) EXIT 0 nach den Änderungen; 10 Dateien / 107 Tests der
betroffenen Suiten grün (AssetRegistry, PrefabSystem, frontier-soulstones, FrontierSoulstone,
SoulstoneStationUI, FrontierPackMobMotion/Visuals, FrontierLoadoutProjection,
AureliaMapArrowBearing, localLootGuard).

**Nicht-meine Störungen im Gesamtlauf (21/4082):** `aurelia-landmarks` (Stack-Overflow in
den Terrain-Contracts — Parallel-Session, `aurelia-terrain.ts`/`aurelia-structures.ts`
dirty), `AureliaStructureColliders`, `LevelSunOwnership` (liest den dirty WorldBuilder),
`TerrainHeightProvider.shiftGuard` (588 s, Timer-Pathologie), `EntityRenderer`
(`scene.add is not a function` — Test-Env), `FrontierColliderFingerprint` (dist≠src),
`FrontierQuestRuntime`/`playerLifecycleRuntime` — keine dieser Dateien referenziert ein heute
geändertes Modul.

**Session-Ende rot, laufende Parallelarbeit:** ein Waypoint-System (`WaypointUI.ts`,
Director ~964, WorldBuilder ~1173–1199, `FRONTIER_WAYPOINTS`) ist mid-edit —
`MeshBasicMaterial` mit `emissive` (Basic hat kein Emissive) und
`getDiscoveredWaypoints`/`teleportToWaypoint` fehlen noch auf
`ClientWorldRuntimeCoordinator`. Gehört der Parallel-Session, nicht angefasst.

---

## 8. Nachtrag 2026-10-09 (2) — Punkt 11: Flow Fields

Die Wurzelursache aus `SCALE_AUDIT_30_POINTS.md`: der Path-Cache ist
`"sx,sz->ex,ez"` — Startzelle im Key. N Mobs an N Zellen, die EINER
geteilten Zielzelle (dem Spieler) nachjagen, produzieren N Cache-Misses
und N vollständige A*-Runs pro Repath-Tick (`EnemyAIExpansion` repatht
alle 0,5 s).

**Das Feld ist in `PathfindingSystem` gebaut, nicht als eigenes System** —
es besitzt das Grid, und ein zweiter Owner derselben (x,z)→Kosten-Mapping
wäre der `duplicate-mapping-ownership`-Doctrine-Trap.

- `FlowField` = `{ goalGx, goalGz, cost: Float32Array, stepX/stepZ: Int8Array }`
  — Dijkstra VOM Ziel (ein Sweep preist jede Zelle, ein zweiter faltet den
  billigsten Nachbarn in den Abwärtsschritt). Deterministisch: DIRS-Reihenfolge,
  Heap-Tiebreak auf Zellindex, First-Cheapest im Fold — zwei Läufe über dasselbe
  Grid sind byte-identisch.
- **Graduierung (`FLOW_FIELD_GRADUATION_MISSES = 2`):** ein Agent mit einem
  einzigartigen Ziel bleibt auf A* — die Dijkstra preist das ganze Grid, A*
  nur den Korridor zum Ziel. Der zweite Miss zum selben Ziel ist der Beweis,
  dass das Ziel geteilt ist; das Feld wird NACH dem eigenen Pfad dieses Agent
  gebaut, wartet also nie auf eine Dijkstra, die er nicht brauchte.
- `flowDirection(start, end)` — O(1)-Steering-Antwort (Einheitsvektor) für
  Crowd-Mitglieder, die keinen Wegpunkt-Listen-Polyline brauchen.
- **Invalidierung:** `markBlocked`, `rebuildFromStaticColliders` und `destroy`
  rufen jetzt `_invalidatePathCaches()` — Feld UND Pfade UND Nachfragezähler.
  Ein Feld preist Zellen, die nach einem Grid-Edit nicht mehr begehbar sind.
- Diagnostik: `flowFieldSize` / `flowFieldHits` / `flowFieldBuilds` in
  `getStaticGridDiagnostics()`.

**Test:** `test/client/engine/gameplay/systems/PathfindingSystem.flowField.test.ts`
(9 Tests) — O(1)-Richtung, Graduierung, Pfad-Validität, Feld≡A* auf offenem
Grid, Invalidierung-durch-Wand, unerreichbares Ziel, Determinismus über zwei
Systeme, Cache-Bound (≤4 Felder), Cardinal-only-Schritte. **Mutationsgeprüft:**
(1) Feld-Lesezugriff in `findPath` deaktiviert → Graduierungstest fällt;
(2) Invalidierung aus `markBlocked` entfernt → Invalidierungstest fällt.
Beide Mutationen wieder zurückgenommen.

**Beweis:** 14/14 PathfindingSystem-Tests (alt + neu); 22 Dateien / 180 Tests
`test/client/engine/gameplay` grün; `tsc --noEmit` (client) EXIT 0;
`validate:architecture` 0 Violations; `validate:doctrine` 0 Fehler / 24
Warnungen (Bestand, keine in `PathfindingSystem.ts`).

---

## 9. Nachtrag 2026-10-09 (3) — Punkt 10: Asset-Cache-Leck geschlossen

Der Audit-Befund „Assets lecken": `GltfModelCache.cache` und
`.reports` waren module-level `Map`s mit einem
Voll-Clear-only-Dispose. Der Wachstumstreiber war banal:
`createBestAvailableInstance` feuert für jeden ungeladenen Key
ein `loadGltfModel`, und jeder Key ohne `.glb` — die meisten,
die Bibliothek ist prozedural — schreibt einen `missing`-Report,
den nie jemand entfernt.

**Was geändert ist** (`GltfModelCache.ts`):

- `BoundedCache<K,V>` (neue Klasse, dieselbe Datei, exportiert):
  insertion order = recency, `get` re-insertet, bei Cap wird der
  LRU evicted, `onEvict`-Hook, `evictions`-Zähler, `clear()`
  setzt den Zähler zurück.
- `cache` = `BoundedCache` (Cap `MAX_CACHED_MODELS = 32`) mit
  `disposeEntry` als Eviction-Hook — exakt die Entsorgung, die
  `clearGltfModelCache` bei Teardown macht (Geometrie, Material,
  Texturen), jetzt auch pro Eviction. Aus dem Inline-Loop von
  `clearGltfModelCache` extrahiert.
- `reports` = `BoundedCache` (Cap `MAX_MODEL_REPORTS = 512`,
  FIFO, reine Daten). `pending` war nie ein Leak (Self-Bounding:
  Löschung beim Load-Ende).
- `getGltfModelCacheStats()` — `cachedModels`, `pendingLoads`,
  `reports`, `modelEvictions`.
- **Korrektur am Audit:** `ResourceManager.soundCache` war nie
  unbegrenzt — `unloadResource` löscht beim GC (refCount 0 +
  `unloadDelayMs`), `dispose()` räumt auf.

**Drei.js-Annahme, die die Eviction sicher macht:** `dispose()`
einer geteilten Geometrie/Textur entfernt nur die GPU-Puffer;
die JS-seitigen Attribute bleiben, ein live-Instanz re-uploadet
beim nächsten Draw. Ein evicted Key fällt außerdem auf das
prozedurale Template zurück (`createGltfInstance` → null).

**Test:** `test/client/gameplay/assets/GltfModelCache.eviction.test.ts`
(9 Fälle) — BoundedCache-Policy unitär plus Integration über den
echten `loadGltfModel`-Pfad mit gestubtem `fetch` (die
`historyApiFallback`-Antwort für 600 missing Keys; ein minimal
gültiges GLB — Header + JSON-Chunk, leere Scene — für die
Modell-Cap). **Mutationsgeprüft:** LRU-Refresh aus `get` entfernt
→ 2 Tests rot; Eviction-Schleife aus `set` entfernt → 9/9 rot.

**Beweis:** 9/9 neue Suite; FeelLayer 106/106 (die Suite, die die
geteilte Material-Semantik von `GltfModelCache` pinnen); Asset-
Suites 115/115; `tsc --noEmit` (client) EXIT 0;
`validate:architecture` 0 Violations; `validate:doctrine` 0 Fehler
/ 24 Warnungen (Bestand, keine in `GltfModelCache.ts`).

**Offen (bewusst):** kein globales GPU-Budget übergreifend über
GltfModelCache, AssetLoader und SurfaceTextureLibrary — jede
Einzel-Map ist jetzt bounded, die Querschnitts-Summe nicht.

---

## 10. Nachtrag 2026-10-09 (4) — Audit-Korrekturen + Punkt-2-Lücke

Drei Punkte der 30-Punkte-Liste waren überholt oder falsch
befunden; alle drei sind jetzt korrigiert, einer mit Code:

- **Punkt 24 (CCD) war schon geschlossen.**
  `CollisionAuthoritySystem.resolveMovement()` sub-stept
  (`PHYSICS_CONSTANTS.CCD_MAX_SUB_STEP = 0.35`, der
  promote te Wert aus `VoxelBodyPhysics`) mit
  Delta-Akkumulation — `_resolveSingleStep` liefert den
  akzeptierten Delta des Chunks. Dedizierte Suite
  `test/network/CollisionAuthoritySystem.ccd.test.ts` (8
  Fälle) war bereits grün. Nur der Audit-Text war überholt.
- **Punkt 2 (Spatial-Strukturen) war falsch befunden.**
  `SpatialPartitionSystem` ist kein „totes Duplikat" von
  `SpatialGridSystem`: es ist die Struktur MIT der räumlichen
  Abfrage (`queryRadius`, `getRelevantEntityIds`), wird in
  beiden Bootstraps konstruiert und von
  `CharacterActorSystem.collectCandidateIds` konsumiert. Die
  Verwechslung kam von den Namen: `SpatialGridSystem` ist
  das self-describte „debug/overlay"-System.
- **Die echte Lücke hinter Punkt 2 war die Verdrahtung:**
  `phase3-gameplay.ts` übergibt `profiles: []`, und
  `collectCandidateIds` antwortete darauf mit einer
  All-Entities-Iteration — jede Entity wurde geholt und an
  `resolveProfile` verworfen, jeden Frame. **Gefixt:**
  Early-Out bei `profiles.length === 0`
  (`CharacterActorSystem.ts:213`). Ein System ohne Profile
  kostet jetzt nichts; die Profile selbst sind
  Gameplay-Datenarbeit und bleiben offen.
  **Beleg:** `test/client/gameplay/CharacterActorSystem.profiles.test.ts`
  (4 Fälle), mutationsgeprüft (Early-Out weg → Test rot;
  Partition-Query weg → Test rot). 12/12 mit
  BootstrapPhaseContracts + SpatialPartition; `tsc --noEmit`
  EXIT 0; `validate:architecture` 0 Violations;
  `validate:doctrine` 0 Fehler / 24 Warnungen (Bestand).