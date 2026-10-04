# Aurelia Frontier — Phase 0 & Step 1

**Datum:** 2026-09-28
**Umfang:** Determinismus-Härtung, Large-World-Projektion, Floating Origin (koordinaten- und renderer-seitig), Build-Infrastruktur
**Endzustand:** `tsc === 0` im Client, `tsc` grün in `shared-contracts` und in beiden Strict-Satelliten.
**Laufzeitverhalten:** weitgehend ungetestet. Siehe [Was nicht verifiziert ist](#was-nicht-verifiziert-ist).

---

## Ausgangslage

Der Client-Typecheck war beim Sessionstart **rot mit 107 Fehlern in 22 Dateien**. `npm run dev` lief trotzdem, weil
`client/webpack.config.js` `transpileOnly: !isProduction` setzt — der Dev-Bundler typecheckt nicht, nur der
Production-Build. `npm run build:client:prod` war damit rot.

Die Fehler waren **keine Kosmetik**. Mehrere davon waren zur Laufzeit stille Feature-Tode: kein Fehler, kein Log,
nur ein Feature, das nie funktioniert hat. Details unten.

---

## Was gebaut wurde

### Phase 0 — die Blocker

| # | Blocker | Lösung |
|---|---|---|
| B1 | `exactOptionalPropertyTypes` global nicht gesetzt, repo-weite Umstellung unabschätzbar | Zwei Strict-Satelliten statt globalem Flag: `client/tsconfig.world.json` für Welt-/Streaming-Module, `client/tsconfig.worker.json` für Worker |
| B2 | Determinismus-Shim fiel auf die Wanduhr zurück; 32-Bit-LCG; Timer allozierte pro Tick | PCG32 über `Math.imul`, tick-getriebene Zeit ohne Fallback, allokationsfreier Timer mit dichtem Array |
| B3 | Far-Plane fest auf 1000 m verdrahtet (2 Stellen) | `ProjectionPolicy` als einziger Eigentümer; 5000 m Default, Log-Depth als Boot-Option |
| B4 | Ein Rebase sähe für den Authority-Gate wie ein Teleport aus | Rebase ist ein **Render-Space-Transform**, kein State-Mutation. Typ-level isoliert |
| B5 | Keine Worker-Pipeline, `self` im DOM-Lib ein `Window` | `src/workers/` geroutet über `tsconfig.worker.json` (`lib: WebWorker`, kein DOM) |

### Step 1 — Floating Origin

```
SECTOR_SIZE_METRES = 4096          Sektor-Grid, Int32
RenderOriginShift                  f64-Ursprung + Save/Restore-Fenster
OriginRebaseSystem                 verteilt EINE Instanz an ALLE Renderpfade
Band = 256 m                       Rebase-Entscheidung liegt in beginRenderFrame
```

**Die zentrale Designentscheidung:** Die Rebase-Entscheidung liegt in `RenderOriginShift.beginRenderFrame`, **nicht**
in einem eigenen Tick. Ein Tick hätte eine Reihenfolgeabhängigkeit erzeugt — der Tick müsste *vor* dem Render laufen,
und das liest man in keiner einzelnen Datei. Versagt es, ist die Welt still eine Frame lang im falschen Ursprung
gerendert: kein Fehler, nur ein Zittern.

**Die zweite Entscheidung:** alle **drei** Render-Einstiegspunkte sind umhüllt, nicht nur die offensichtlichen:

| Pfad | Wer rendert die Welt | Rebase |
|---|---|---|
| `PS1RenderingPipeline.render()` | selbst, + Viewmodel | ✅ |
| `Renderer.render()` | selbst, + Viewmodel | ✅ |
| Crunchy-Zweig in `EngineBootstrapCore.ts:308` | die Render-Schleife selbst | ✅ |
| `CrunchyModernPipeline.update()` | niemand — sampled nur eine Textur | ❌ zu Recht nicht |

Der dritte ist der, den man übersieht: er hängt an einem Boolean, also wäre der Rebase in einem visuellen Modus
korrekt und im anderen stillschweigend weg.

Die Verschachtelung im Crunchy-Zweig ist **Pflicht, nicht Kosmetik**: dessen `catch`-Block fällt auf
`renderingPipeline.render()` zurück, das seine eigene Hülle hat. Eine offene Hülle über dem `throw` hätte
`beginRenderFrame` re-entrant aufgerufen und aus einem heilbaren Renderfehler einen permanenten gemacht.

---

## URL-Schalter

| Parameter | Wirkung |
|---|---|
| `?logdepth=1` | Logarithmischer Tiefenpuffer, far = 100 000 m. **Boot-Option, kein Toggle** — `logarithmicDepthBuffer` ist ein Konstruktions-Flag des `WebGLRenderer` und zur Laufzeit nicht umschaltbar |
| `?far=<m>` | Far-Plane der klassischen Projektion. Zum Bisecten |
| `?rebase=<m>` | Rebase-Band. **`?rebase=0` schaltet den Floating Origin vollständig ab** — der billigste Test, ob er an einem Symptom beteiligt ist |
| `?world=<m>` | Spielradius in Metern. Achtung: erhöht nur den Push-back, **nicht** das generierte Terrain |

---

## Die gefundenen Bugs

Das war der eigentliche Wert der Sitzung. **107 Compile-Fehler, dahinter 11 echte Funktionsbugs** — alle älter
als die Sitzung, alle still:

| Befund | Effekt |
|---|---|
| `FrontierJobSystem.claimBounty` benutzte nicht migrierte Bezeichner | **ReferenceError bei jedem bestätigten Kill** |
| `FrontierEliteCombatPort` string- vs. handle-verschlüsselt | **Frost Nova und Charged-Bolt-Fächer feuerten nie** |
| `AbilitySystem` heißt die Methode `activateAbilityIgnoringCost`, Port verlangt `activateIgnoringCost` | Port bekam eine lebende Instanz, deren Methode zur Laufzeit `undefined` war — erster Elite-Tod hätte geworfen |
| `createOrthographicCamera` ohne `const ortho` | **Jeder Wechsel in die Ortho-Editor-Kamera warf** |
| `resolveHandleForEntityId` in falscher Richtung aufgerufen | Elite-Index blieb permanent leer |
| `ClientWorldRuntimeCoordinator.showNotification` existierte nicht | **Schmiede-Ergebnisse, Bounties, Cloak-Ablehnungen fielen still ins Leere** |
| `LevelPersistenceService` las `entitiesCreated` statt `entityCount` | Admin-Panel zeigte leere Counts |
| `pickSpawnerEntry` ohne `packRole` im Typ | **Jeder Mob aus einem handplatzierten Spawner war ein Swarmer** |
| `pickWeightedEntry` ohne Null-Guard | garantierter TypeError pro Weltzelle |
| `TexturePaintTool` nie konstruiert | `'TEXTURE'`-Slot im Kernel seit jeher deklariert, aber ohne Mieter — 518 Zeilen toter Code |
| `AureliaCompassHUD` verglich `poi.kind === 'enemy'` | toter Zweig, Enemy-POIs ohne Icon |

Drei Muster, die öfter auftraten als die einzelnen Bugs:

1. **Der Vertrag war die veraltete Seite, nicht die Implementierung.** `setOnEntityTransformCommitted` erlaubte
   kein `null`, die konkrete `GizmoSystem`-Klasse schon. `EffectSystem` war im Konstruktor injiziert, ich hätte
   fast einen zweiten Weg gebaut.
2. **Kommentare, die lügen.** `bootstrapClientRuntime.ts` behauptete „both methods exist with these exact
   signatures". Sie existierten nicht. Solche Kommentare sind gefährlicher als keine — sie halten den nächsten
   Leser davon ab, nachzusehen.
3. **Auch die Reparaturen brauchten Reparaturen.** `claimBounty` war eine halb durchgezogene Umbenennung;
   `activateIgnoringCost` ist ein Alias, weil die Pipeline umbenannt wurde.

---

## Was nicht verifiziert ist

Das ist der wichtigste Abschnitt.

- **Kein einziger Rebase hat je ein Bild gesehen.** Alles ist vom Compiler bestätigt, nicht von einem Renderer.
- **Die 11 Funktionsbugs sind behauptet, nicht belegt.** Besonders `claimBounty` verdient einen Blick: es lief
  bei jedem Kill, und „der Fehler ist weg" ist eine Behauptung.
- **Der Symptomstand am Sessionende ist ungeklärt.** Es gab ein „Durchfallen nach dem Teleport". Drei Erklärungen
  wurden dafür formuliert (`?world=`, Far-Plane, Rebase) — **keine davon wurde bestätigt**, und die erste war
  nachweislich falsch. `?rebase=0` und `?far=1000` waren als Bisect-Werkzeuge gebaut, aber es kam nicht dazu.
- **`EngineBootstrapper.ts:157`** (der monolithische Pfad) wurde symmetrisch verdrahtet, nicht weil gesehen wurde,
  dass er rendert.
- **Die Wires `setEffectSystem` und `TexturePaintTool` im Phased-Lifecycle** sind offen. Sie stehen im
  Projektspeicher.

---

## Neu angelegt

| Datei | Zweck |
|---|---|
| `client/src/1-kernel/core/world/precision/SectorCoordinate.ts` | Sektor-Typen, f64↔Int32, `packSector` |
| `client/src/2-systems/render/world/RenderOriginShift.ts` | f64-Ursprung, Save/Restore, Rebase-Entscheidung |
| `client/src/2-systems/render/world/OriginRebaseSystem.ts` | eine Instanz an alle drei Pfade, Diagnosezeile |
| `client/src/2-systems/render/world/ProjectionPolicy.ts` | near/far/log-depth als Single Source of Truth |
| `client/src/workers/ChunkSeedWorker.ts` | deterministische Chunk-Seed-Ableitung + Worker-Handshake |
| `client/tsconfig.world.json` | Strict-Perimeter, Weltmodule |
| `client/tsconfig.worker.json` | `lib: WebWorker` ohne DOM |

Geändert: `deterministic-utils.ts`, `Camera.ts`, `Renderer.ts`, `PS1RenderingPipeline.ts`, `EngineBootstrapCore.ts`,
`EngineBootstrapper.ts`, `EngineTypes.ts`, `CameraStateAdapter`-Port, `FrontierContracts.ts`, `webpack.config.js`,
`tsconfig.json`, `package.json`, `types.ts` (`GameEvents`), `DummyEnemySystem.ts`, `AbilitySystem.ts`,
`FrontierEliteModifierSystem.ts`, `FrontierJobSystem.ts`, `FrontierCrowdSystem.ts`, `FrontierVisibilitySystem.ts`,
`FrontierContracts.ts`, `EditorAuthorityCoordinator.ts`, `SelectionSystem.ts`, `EntityRenderer.ts`,
`AdminPanelController.ts`, `SpawnPointComponent.ts`, `WeaponSystem.ts`, `PrefabSystem.ts`,
`ClientWorldRuntimeCoordinator.ts`, `LevelPersistenceService.ts`, `AureliaCompassHUD.ts`, `TopActionBar.ts`,
`GizmoSystem.ts`, `DummyEnemySpawnerEvaluator.ts`, `TexturePaintTool.ts`.

---

## Offener Bug (gemessen, nicht Phase 0)

### Teleport landet unter der Terrain-Karte

**Symptom.** Nach einem Positionswechsel (Teleport/Respawn) steht der Spieler 1–2 m unter dem Boden. Nach
einigen Metern wird er in die Kartenmitte zurückgesetzt. Spawn und normales Laufen sind unauffällig.

**Status: VORHANDEN, NICHT DURCH DIESE PHASE VERURSACHT.**

Belegt durch Bisect gegen den Vorzustand:

| Lauf | Konsole | Symptom |
|---|---|---|
| `?autostart=aurelia_frontier` | — | vorhanden |
| `?autostart=aurelia_frontier&rebase=0&far=1000` | `[OriginRebaseSystem] ?rebase=0 — floating origin DISABLED for this session.` | **vorhanden** |

Der zweite Lauf entspricht funktional dem Stand vor dieser Phase: kein Rebase, Far-Plane wieder 1000 m. Der Fehler
tritt dort unverändert auf. **Weder der Floating Origin noch die Projektionsänderung sind die Ursache.**

**Auswirkung auf Phase 0/1.** Der Floating Origin ist damit als Ursache entlastet — widerlegt ist die
Hypothese „der Rebase schlägt beim Teleport in den Boden". Bewiesen ist damit nicht, dass er funktioniert; das
bleibt der offene Beweis aus dem nächsten Abschnitt.

**Verdachtsrichtung für die spätere Fehlersuche** (nicht verifiziert, bewusst als Hypothese notiert):
Der Teleport-/Respawn-Pfad bestimmt nach dem Positionswechsel die Bodenhöhe neu — Ground-Seating oder
Nav-Mesh-Projektion. Anker: `FrontierPackSpawner.getPlayerXZ()`
(`client/src/2-systems/gameplay/systems/frontier/FrontierPackSpawner.ts:511`) löst den Spieler auf, gibt aber nur
`{x, z}` zurück und damit **keine Höhe**. Die Suche gehört in den Respawn-Pfad, nicht in den Renderer.

**Geschichtliche Anmerkung, weil sie für die Methode wichtig ist.** Für dieses Symptom wurden drei Erklärungen
formuliert (`?world=`-Radius, Far-Plane, Rebase), **keine wurde bestätigt, die erste war nachweislich falsch**.
Richtig war am Ende nur die Messung. Die Bisect-Schalter `?rebase=0` und `?far=1000` entstanden aus diesem
Scheitern — vorher gab es sie nicht.

---

## Was als nächstes kommt

1. **`__teleport(x, y, z)`** neben den F12-Hooks. Anker: `FrontierPackSpawner.getPlayerXZ()` löst den Spieler
   auf, liefert aber nur `{x, z}` — für einen Teleport braucht es das Entity.
2. **Der eigentliche Beweis**, drei Schritte:
   ```
   __teleport(500000, 0, 500000)
   console.log(camera.position)   // steht auf ~500 000
   // ein paar Sekunden laufen
   // → [render.origin-rebase] re-based 1x
   console.log(camera.position)   // steht IMMER NOCH auf ~500 000
   ```
   Schritt 2 und 4 zusammen sind der Beweis: absolute Weltkoordinate stabil, Renderursprung mitgewandert.
   Ohne Rebase wäre Schritt 4 unmöglich.
3. **Dann erst Step 2**: `TerrainChunkPool`, Chunk-Zustandsautomat, `ChunkSeedWorker` tatsächlich instanziieren
   (er ist gebaut und typseitig verifiziert, aber nie gebündelt worden).

---

## Zur Methode

Diese Sitzung hat ~40 Änderungen ohne laufenden Compiler gemacht. Ergebnis: **neun eigene Fehler**, davon zwei,
die das Spiel gar nicht booten ließen. Alle wurden gefunden — aber nur, weil alle 20 Minuten jemand
`npm run type-check` laufen ließ und die Ausgabe gepostet wurde.

Die tragfähigste Einzelmaßnahme waren **`findstr`-Ausgaben von Hand**. Ich habe kein Terminal und kein Grep; die
Stellen, die ich nachgeschlagen habe, waren die, die ich richtig gemacht habe. Blind gelesen habe ich fünfmal
dieselbe Zeile nicht treffen können, weil dort ein unsichtbares Zeichen steckte.

Die teuerste Gewohnheit war, **plausible Erklärungen wie Diagnosen zu formulieren.** Drei Symptome, drei
Erklärungen, keine bestätigt — und die erste war nachweislich falsch, weil ich sie aus einer Datei abgeleitet
habe, die ich nie gelesen hatte. Zwei eigene Fehler entstanden auf genau diesem Weg: ein doppeltes `dispose()`
(weil ich zwei Drittel der Datei gelesen und das letzte Drittel angenommen hatte) und ein umbenanntes `METERS`
(weil ich schneller tippe als ich nachsehe).

**Lehre, die ich mitnehme:** In einer Umgebung ohne Compiler und ohne Suche keine Diagnose stellen, die auf einer
passenden Geschichte beruhet. Erst messen, dann erklären — und wenn das Werkzeug zum Messen fehlt, das Werkzeug
zuerst bauen. Die `?rebase=0`- und `?far=1000`-Schalter sind genau das, und sie entstanden aus dem Scheitern
einer Diagnose, nicht aus einer Erklärung.
