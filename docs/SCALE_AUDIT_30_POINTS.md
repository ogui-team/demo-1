# SCALE AUDIT — 30-Punkte-Bibel gegen die AURELIA-Engine

**Datum:** 2026-10-03
**Methode:** Datei-Audit (grep + read), kein Terminal. Keine Live-Messung, keine Performance-Profiling-Zahlen.
**Bewertungsskala:** `GUT` = produktiv verdrahtet · `TEILWEISE` = Kern existiert, Lücke/Einseitigkeit · `FEHLT` = nicht gebaut.

## Nachtrag — 2026-10-05: Punkt 17 gebaut, Punkt 2 bereinigt, Punkt 8/27 korrigiert

Am HEAD nachgemessen und **implementiert**, nicht nur geprüft. Belege stehen bei den Punkten.

> **Handover:** `docs/SESSION_HANDOFF_2026-10-05.md` — Stand, offene Rechnung, und welche Dateien
> von dieser Arbeit sind (der Baum war den ganzen Tag dirty mit fremder Arbeit).

| # | Status heute | Was sich geändert hat |
|---|---|---|
| 17 | **Geschlossen** | Server filtert jetzt nach Sichtbarkeit, nicht nach Distanzkugel. `snapshot/ServerVisibility.ts`, Telemetrie unter `/status` → `serverVisibility` |
| 2 | **bereinigt** | `SimulationKernel` trug ein Feld, das eine Integration behauptete, die es nicht gab — mit dem falschen Methodennamen. Siehe Punkt 2. |
| 8, 27 | **korrigiert, nicht geschlossen** | `new Worker` existiert und der Pool wird konstruiert. `requestSeed` hat trotzdem null Aufrufer, weil es keine Seed-Kette gibt. Siehe Punkt 27. |

Die Zählung am Dokumentanfang (GUT 5 / TEILWEISE 16 / FEHLT 9, Stand 2026-10-03) bleibt als
datierter Ausgangspunkt stehen. **Stand 2026-10-05:** GUT 7 · TEILWEISE 14 · FEHLT 7 · gebaut-aber-nicht-verdrahtet 2.

> **Punkt 17 war der einzige dieser drei, der das Spiel verändert hat.** Alles andere auf dieser
> Liste ist Framerate, Bandbreite oder Politur. Er war auch der einzige, der ein Exploit war.

## Nachtrag — 2026-10-09: Punkt 12, Dispose-Seite geschlossen

Der Level-Teardown (`clearActiveLevelHelper`) behauptete, alles
unter der Level-Gruppe zu entladen — und tat es für Meshes und
Linien. Bei **Sprites** griff dieselbe Regel zweimal falsch:

1. `THREE.Sprite` trägt als `geometry` das **modulweit geteilte**
   Quad von three.js (`_geometry` in `Sprite.js`). Die Traverse
   hat es pro Label (~20) `dispose()`t — eine Shared Resource, die
   keinem Level gehört, und jeder noch lebende Sprite (Health-Bar,
   Pickup-Prompt) wird zum Re-Upload gezwungen.
2. `material.dispose()` entlässt **nicht** die `map`. Die
   `CanvasTexture` pro Label (512×96, GPU-Upload) überlebte
   jeden P-Toggle-Rebuild.

Behoben: Sprite-Zweig **vor** der geometry-Keyed-Regel in
`ClientWorldRuntimeCoordinatorHelpers.ts` — Shared-Geometry
wird übersprungen, Material und `CanvasTexture`-Map werden
entlassen (`instanceof THREE.CanvasTexture` als
Eigentums-Guard: eine gecachte `Texture` gehört nicht dem
Level). Die Atlas-Hälfte des Punktes bleibt offen.

Beleg: `test/client/engine/runtime/
ClientWorldRuntimeCoordinator.levelTeardown.test.ts` (3 Tests,
mutationsgeprüft — Zweig entfernt → Texture-Dispose 0×;
Shared-Geometry-Dispose → rot; Guard entfernt → Nicht-Canvas-Map
wird entlassen). Doctrine: `docs/AGENT_DOCTRINE.md` §1,
„The texture the material owned".

## Nachtrag — 2026-10-10: Punkt 14 (Boids/Flocking) geschlossen

Der Audit-Befund „Nur Separation, kein Flocking" war zur
Hälfte ein Datenmodell-Problem: die Infrastruktur existierte,
aber nichts las sie.

- `FrontierCrowdActor.headingX/Z` wurden in `pushActor`
  entgegengenommen und im SoA gespeichert — mit Docblock
  „Used for alignment (boids)" — aber der Solve las sie nie.
- `FRONTIER_CROWD.cohesionWeight` (0.15) und
  `alignmentWeight` (0.1) standen im Vertrag, mit Docblocks
  „stick together" / „move together" — aber kein Code las sie.
- Der Producer (`FrontierPackSystem.fillCrowdFrame`) fütterte
  keine Headings; ohne echte Headings würde Alignment alle
  Mobs nach Osten ziehen (der Default ist (1, 0)) — der
  Producer war also nicht „zu ergänzen", sondern **musste**
  ergänzt werden, bevor der Solve sicher eingeschaltet werden
  kann.

Behoben: beides. Der Solve läuft im selben 3×3-Walk, gated
durch `FRONTIER_CROWD.flockRadiusMeters` (2.0 = eine Zelle —
der Radius ist auf eine Zelle gekappt, weil der 3×3-Walk sonst
Paare am Fensterrand verfehlen würde), und die Kräfte werden in
die **pre-Relaxation-Summe** gefaltet: Relaxation, harter
Schritt-Clamp und die NaN-Unmöglichkeit gelten unverändert.
`fillCrowdFrame` füttert `cos/sin(mobWanderHeading[slot])` —
die echte Facing-Richtung für jeden Zustand, der auf dem
Wander-Heading steuert, und die letzte Facing für die Zustände,
die anders steuern (Chase/Return), wo der Alignment-Nudge
(≈0,03 m/Frame) weit unter der Chase-Geschwindigkeit liegt.

Der Nudge-Kanal ist derselbe wie bei der Separation:
`apply()` → `onResolved` (Versatz, Clamp 0,45 m) →
`captureSeparation(dt)` skaliert zu m/s →
`getSeparationVelocity` → Bridge → Velocity-Nudge — die
CollisionAuthority läuft danach auf dem kombinierten Schritt,
also bleibt die Autorität bei der Kollision.

Belege: `test/client/engine/gameplay/
FrontierCrowdSystem.flocking.test.ts` (7 Tests: Kohesion,
Alignment, Radius-Grenze, Isolat, Clamp, Determinismus,
Debug-State — mutationsgeprüft: Gate weg → 2 rot; Early-Out
zurück → 2 rot) und die In-Browser-Suite Check F (F1–F4,
`?test=crowd`). 89 Frontier-Tests am Client grün,
`validate:architecture` 0 Fehler.

## Nachtrag — 2026-10-10: Punkte 15, 19, 28 — Diagnosen korrigiert

Drei Punkte blieben nach dem Durchgang der offenen Liste
als „Lücken" stehen, bei denen die Lücke nicht dort ist,
wo der Audit sie sah. Kein Code wurde für diese drei
geändert — die Korrektur ist die Arbeit.

**Punkt 28 (PRNG Map-Seeds).** `hash2` ist seed-los,
aber nicht vergessen: die Koordinaten-Seele IST die
Designentscheidung. `getDeterministicSurfaceHeight` ist
dokumentiert PURE, weil der Server
(`CollisionAuthoritySystem`) und die Client-Vorhersage
dieselbe Höhe aus denselben Argumenten brauchen — ein
Modul-Seed, den beide Seiten bei jedem Map-Load identisch
setzen müssen, würde genau die Eigenschaft einbüßen, für
die die Funktion in `packages/shared-contracts` lebt. Und
es gibt genau eine Aurelia-Map, deren Terrain sich
überhaupt unterscheiden könnte. Ein pro-Map-Seed ist nur
dann ein echter Gewinn, wenn eine zweite Aurelia-Map
existiert — bis dahin ist der „Fehler" das korrekte
Verhalten. (Dasselbe Muster wie Punkt 21: die Diagnose
war statisch richtig und kontextuell falsch.)

**Punkt 19 (FBO Blood-Splatting).** Das Faden ist kein
Bug, sondern die dokumentierte Trade-off-Entscheidung im
Header von `BloodSplatField.ts`: Persistenz kostet ein
Ping-Pong-FBO, einen Fade-Pass und ein manuelles Clear
bei jedem Moduswechsel — gegen einen 16-Splat-Pool mit
14 s Lebensdauer. Die Technik des Punktes (deferred
Depth-Reconstruction) existiert und ist exakt.

**Punkt 15 (Deferred Decals).** Die Mechanik ist bereits
generisch (`radius`/`lifetime`/`seed` pro Splat; das
Pixel-Shading malt überall, wo die rekonstruierte
Weltposition liegt). Was fehlt, ist ein **Verbraucher** —
ein Spielsystem, das Bodenzonen malt. Keines existiert
(drift_bomb ist eine Scoreboard-Mechanik ohne Zonen).
Eine AoE-Decal-API ohne Aufrufer zu bauen wäre das
Unwired-Primitive-Muster, das dieser Audit selbst bei
Punkt 21 als bewusste Nicht-Entscheidung dokumentiert hat.

**Damit ist die offene Liste vollständig triagiert:**
jeder verbleibende Punkt ist entweder bewusst nicht gebaut
(4, 8, 15, 19, 21, 27, 28), default-off-Verdrahtung (7),
oder ein großer Strukturbau (1 SoA-vs-OOP, 6
Binärprotokoll, 20 WebRTC, 22 Fixpunkt-Arithmetik, 29
IndexedDB-VFS, 30 WASM-SIMD), der eine eigene
Designentscheidung und einen eigenen Termin braucht.

## Nachtrag — 2026-10-10: Punkt 6 (Binäres Netzprotokoll) — Codec gebaut, default off

Der Befund „100 % JSON" war richtig, aber die halbe
Gegenseite existierte schon: `encodeSnapshotBinary` im
Server (`server/src/snapshot/BinarySnapshotCodec.ts`) war
ein funktionierender Encoder **ohne Verbraucher** — der
Client konnte die Frames nicht lesen, und `SNAPSHOT_BINARY=1`
hat Frames ausgeliefert, die in `JSON.parse` starben. Das
Repo wusste das und hatte die Bedingung selbst dokumentiert:
„a client decoder that round-trips type/velocity (still to be
written)".

Geliefert:

- Das Format wohnt jetzt in `packages/shared-contracts`
  (`snapshot/BinarySnapshotCodec.ts`) — EINE Quelle der
  Wahrheit für beide Seiten. Der Server-import zeigt
  dorthin; der Node-Buffer-Spike ist gelöscht. Kein
  `Buffer`, sondern `Uint8Array`/`DataView`: dieselben Bytes
  in Browser und Node.
- Der Decoder round-trippt alles, was der Client liest:
  `type` und `velocity` (die Felder des Gates), außerdem
  alle Header-Identity-Felder (`localPlayerId`, `ack`,
  `lastProcessedInput`, `lastProcessedInputTick`,
  `schemaVersion`, `deltaMode`, `positionHash`).
- **Completeness-Guard**: trägt ein Entity einen Key
  außerhalb der Whitelist (`equipment`,
  `statusMovementModifier`, …), liefert der Encoder null und
  die GANZE Nachricht geht als JSON raus. Kein stiller
  Feldverlust ist das Designziel, nicht ein Review-Schritt.
- Der Client empfängt Binär (`binaryType = 'arraybuffer'`,
  Magic-Check, `decodeSnapshotBinary`) und geht durch
  **denselben** Dispatcher wie Text — die Downstream-Pipeline
  ist encodings-agnostisch.
- Default OFF (`SNAPSHOT_BINARY=1`), genau wie
  `SNAPSHOT_ENTITY_DELTA` — der Flag entscheidet nur, was der
  SERVER schickt; der CLIENT decodiert Binär bedingungslos,
  sobald es ankommt (das ist die Sicherheit, die den Flag
  überhaupt abschaltbar macht). Die binäre Variante liefert
  ihren Beweis erst in einer Zwei-Browser-Messung. Ehrliche
  Reichweite: der Gewinn liegt auf den Sparse-Delta-Records
  (`{id, position}`), weil Voll-Records per Guard nach JSON
  zurückfallen.

**Punkt 22 NICHT in den Codec gezwungen**: die Idee lag
nahe, die Positionsquantisierung als ersten
Fixed-Point-Konsumenten mitzubauen. Sie ist abgelehnt: der
bestehende Pfad trägt float64-Positionen bis zur
Kollisionsautorität, und ein Quantisierungsschritt an der
Leitung wäre eine stille Präzisionsänderung an einem
Authority-Pfad — genau die Klasse von Nebenwirkung, die
dieses Audit an anderer Stelle teuer bezahlt hat. `Fixed`
bleibt ungenutzt, bis ein Simulationskonsument es braucht.

Belege: `test/client/network/SnapshotBinaryCodec.test.ts`
(13 Tests: Voll-Round-Trip, Per-Feld-Presence-Canary,
Sparse-Record, Completeness-Fallback, Header-Layout,
Hostile-Input-Abweis, Determinismus,
Binär-kleiner-als-JSON, Leer-Heartbeat —
mutationsgeprüft: Guard weg → 1 rot, Versionscheck weg →
1 rot, Presence-Bit weg → 3 rot). 64/64 Server-Snapshot- und
Netzwerk-Tests, 31/31 Client-MultiplayerClient-Tests,
`npm run type-check` sauber (Server + Client), Doctrine-Gate
0 Fehler.

## Nachtrag — 2026-10-10, abends: die Zwei-Client-Messung ist gemacht (Punkte 6 + 25)

Der Audit-Standard für die default-off-Features war „bis zu
einer Zwei-Browser-Messung bleibt die sichere Wahl die
korrekte". Die Messung ist erfolgt — headless, mit zwei echten
Sockets, ohne Browser: `scripts/measure-snapshot-bandwidth.mjs`
(plus `scripts/print-protocol-handshake.mjs` für das
Protokoll-Envelope, das der Server beim Join fordert). Gemessen
wurde, was EIN Client empfängt — die Menge, um die es geht —
über ein 12-Sekunden-Fenster auf `aurelia_frontier` mit
340 Mobs, 60 Hz Tick, 20 Hz Input.

**Ergebnis (WORLD_DELTA-Kanal, ein Client):**

| Server-Flags | WORLD_DELTA | Binär-Anteil | Gesamt empfangen |
|---|---|---|---|
| Basis (JSON, Full) | 47,7 KB/s | 0 % | ~50 KB/s |
| `SNAPSHOT_ENTITY_DELTA=1` | 21,3 KB/s | 0 % | 42,6 KB/s |
| **+ `SNAPSHOT_BINARY=1`** | **12,5 KB/s** | **99,6 %** | **21,0 KB/s** |
| `SNAPSHOT_BINARY=1` allein | 46,3 KB/s | **0 %** | 68,3 KB/s |

Drei Schlüsse, alle messbasiert:

1. **Punkt 25 (Entity-Delta) ist ein klarer Gewinn: −55 %** auf
   dem WORLD_DELTA-Kanal. Der Schalter ist jetzt kein Optimismus
   mehr, sondern eine gemessene Verbesserung.
2. **Punkt 6 (Binär) lohnt sich NUR gemeinsam mit Delta:**
   21,3 → 12,5 KB/s (−41 % zusätzlich, −74 % gegenüber Basis),
   und 475 von 477 Frames kamen binär an — die zwei Text-Frames
   sind der Completeness-Guard, der genau dort auf JSON
   zurückfällt, wo ein Feld nicht rund-trippbar ist.
3. **Binär ohne Delta ist wertlos (0 % Binär-Anteil):** mit
   Full-Records trägt JEDE Entity `equipment` /
   `statusMovementModifier`, der Guard fällt auf jedem Frame
   zurück. Keine Enttäuschung, sondern der Guard, der exakt
   tut, was er verspricht — die Messung sieht es schwarz auf
   weiß.

Ehrliche Grenzen: Zwei Headless-Sockets teilen die IP-abgeleitete
Guest-Id (der Server sieht EINEN Spieler — im Client dokumentiert
als eben diese Falle), effektiv also eine Ein-Client-Messung; der
Frame-Zähler ist die Zahl, die gebraucht wird. Der
Frontier-Pack-Kanal (12,5–13,7 KB/s, von beiden Flags unberührt)
ist Punkt 7 Gebiet mit seinem eigenen Skript. Die
Gesamt-Bandbreite eines Clients sinkt von ~50 auf ~21 KB/s.

## Nachtrag — 2026-10-10, Icon-Abdeckung gebaut ( beide Spielmodi)

Frage eines Verifikations-Durchgangs: haben die neu integrierten Items
eigentlich Inventar-Sprites, und funktioniert Droppen online?

**Drops online: ja.** Der autoritative Pfad ist vollständig:
Client (optimistischer Splice, bewusst KEIN lokal-Spawn) →
`ACTION inventory_drop { instanceId }` → Server
`GameSession._handleInventoryDrop` liest die Row VOR dem Konsum
(inkl. Smith-Roll-Metadaten), konsumiert, platziert an der
**Actor-Position** (nicht dem Client-Ziel — Anti-Teleport) und
broadcastet `WORLD_OBJECT_PLACE` an alle. Refusal →
`INVENTORY_ERROR` + `INVENTORY_SYNC` stellen wieder her, ohne die
Drop-Committed-Notification zu feuern. REST-Fallback bleibt 409,
solange eine Live-Session das Inventory hält.

**Icons: nein — und zwar weiter, als die erste Zählung zeigte.**
`ItemIconAtlas.resolveFrameId` fällt für alles außerhalb einer
fixen 30-Frame-Liste auf EIN `unknown_item`-Frame zurück. Der
erste Audit-Zähler fand 22 ungemappte Ids (16 Frontier-Katalog +
6 Archetype-Waffen); der Guard, der daraus gebaut wurde, fand
danach noch **55 weitere** im Client-Katalog — die
Tropen/Mount-Welle (31 Waffen, Munition, Rüstungsteile, Schmuck,
11 Mount-Gear-Ids). Zusammen: 77 Ids renderten denselben grauen
Kasten.

Gebaut:
- **Alias-Map** für 8 Prefix-Mismatches (`pistol` →
  `weapon_pistol`, `weapon_rifle_ar` → `weapon_rifle`, …) — Wiederverwendung
  existierender Frames statt Doppelzeichnung.
- **71 neue Frames** (16 Frontier + 55 Welle-2), gezeichnet über
  Familien-Dispatch: `drawCharm`/`drawMaterial`/`drawRune` für die
  Frontier-Items, neue Zweige in `drawWeapon` (Schwert, Bogen,
  Stab, Haftwaffen, schwere Schusswaffen), `drawAmmo` (Pfeile,
  Batterie, 12ga/556) und `drawSupport` (Mount-Tack, Schmuck,
  Verbrauchsgüter, Rüstungsteile). Paletten pro Familie mit
  per-item Overrides, wo die Farbe die Identität trägt.
- **`SpriteAtlasSystem`-Overlay repariert:** das Debug-Panel
  zeichnete das GESAMTE Atlas in ein fixes 256×128-Canvas — bei
  101 Frames (256×1664) wurde jede Ikone sub-pixel. Jetzt 1:1 die
  ersten zwei Reihen (8 Frames), mit echter Pixel-Geometrie.

Zwei Guards, beide mutationsgeprüft:
- `test/client/engine/render/ItemIconCoverage.test.ts` — keine
  Katalog-Id darf auf den Fallback-Frame zeigen (prüft alle drei
  Kataloge + dass jedes Alias-Ziel ein echter Frame ist; Frame-
  Extraktion asserted Nicht-Leere, damit der Scan nicht vacuös
  werden kann). Mutation (eine Id entfernt) → 2 Suites rot.
- `test/client/engine/render/ItemIconAtlasBuild.test.ts` — ein
  Recording-Canvas-Stub baut das Atlas und zeichnet ALLE 101
  Frames: ~600 Zeilen Shape-Code hatten bisher null
  Ausführungs-Abdeckung. Mutation (undefinierte Variable in
  `drawCharm`) → 2 Tests rot.

Nebenbefund: `FrontierColliderFingerprint` war rot, weil der
Landforms-Agent drei shared-contracts-Dateien bearbeitet hatte
(`aurelia-terrain`, `-landmarks`, `-structures`) ohne
dist-Rebuild. Rebuild (`npm run dev:contracts`) hat es geklärt;
der Geometry-Guard zeigt, dass der neue Verdant-Temple-Hügel die
Server/Client-Collider-Parität hält.

Belege: 362/362 Dateien, 2 977/2 977 Tests grün, `type-check`
sauber, Doctrine-Gate 0 Fehler. Icons laufen für Single- UND
Multiplayer durch denselben Pfad (`InventoryGridUI` +
`ToolbarSystem` → `getGeneratedItemIconUrl`).

---

## Nachschrift — 2026-10-10, spätabends: World-Build-Profil — wo die Sekunde bleibt

`test/client/engine/world/FrontierWorldBuildProfile.test.ts` baut die
Frontier-Welt echt und misst jede Phase (der Builder reportet seine
Phasen selbst — die Instrumentation existierte, sie wurde nur nie
gelesen). Ergebnis einer Run auf der aktuellen Baum:

| Phase | Arbeit |
|---|---|
| **Raising the Stonecrag Spine** (das Heightfield-Bake) | **999 ms** |
| Growing the Verdant Deep (4 Calls) | 291 ms |
| Dressing the lowlands (viele Calls) | ~350 ms |
| Placing the soulstone stations | 39 ms |
| Ringing the landmarks | 14 ms |
| Laying the Old Road (alle Straßen) | 14 ms |
| Sowing/Building/… (Citadel, Hollow, Flüsse, Inseln, …) | ~30 ms |
| **TOTAL** | **~1,4 s** |

Das dominiert: **70 % des Builds ist EIN Pass** — der
Heightfield-Bake. `TERRAIN_SEGMENTS = 512` über die volle 10-km-Welt
= (512+1)² = 263 169 Vertices, jeder mit einer analytischen
Höhenabfrage (~4 µs, micro-benchmarkt) + einer Wald-Dichte-FBM +
~8 Color-Lerps — rund **1 Million Terrain-Funktionsauswertungen in
einem synchronen Block**. Micro-Benchmarks: analytische Höhe
4,0 µs/Sample, Walkable-Höhe 9,1 µs/Sample.

Drei Konsequenzen, alle messbasiert:

1. **Das Bake ist der Build.** Alles andere — Straßen, Siedlungen,
   Wälder, Props — zusammen ~400 ms. Wer den Boot beschleunigen
   will, greift das Heightfield an, nicht die Content-Phasen.
2. **`TERRAIN_SEGMENTS` ist der konkrete Hebel** (Punkt 28, „die
   Welt ist ein PlaneGeometry-Blob", jetzt mit Zahl): 512 → 256
   wäre ein 4× schnelleres Bake bei ~39 m Pitch — der lattice
   beeinflusst NUR die Darstellung (Kollision und Walkability
   laufen über die analytische Funktion), es ist ein reiner
   Auflösung-Boot-Dial.
3. **Der Bake-Memo (`setBakeHeightMemoActive`) hat NULL Aufrufer** —
   die 0,5-m-Zellen-Map, die genau für wiederholtes Sampling
   gebaut wurde, wird nie aktiviert. Für DIESES Bake hilft sie
   nicht (jeder Vertex ist ein eigener Punkt), wohl aber für
   `lowestGroundUnder` (49 Samples pro Footprint) und das
   Prop-Scattering. Aktivieren ist eine Zeile; der Gewinn liegt
   bei den Dressing-Phasen, nicht beim dominanten Pass.

Der Profil-Test bleibt im Baum (asserted nur, dass der Build
komplettiert, plus die echte Invariante
`uniqueMaterials < meshes + instanced`) und läuft mit
`--reporter=verbose`.

---

## Nachtrag — 2026-10-10, spät: die rote Restfläche geschlossen (2 927 Tests grün)

Der vorige Stand ließ 20 rote Tests in fünf Dateien
zurück — alle in den in-flight-Dateien der Parallel-Agenten,
alle seit >14 h unberührt (die Agenten sind nicht aktiv).
Im Auftrag entschieden und geschlossen:

- **`FrontierQuestRuntime` ×6** — `this.ports.grantXp is
  not a function`. Der Commit, der Quest-XP auf den
  gemeinsamen Award-Pfad legte, machte `grantXp` zu einem
  PFLICHT-Port; der Test-Harness (vom 03.10.) hatte ihn
  nie bekommen. Projekt-Tsconfigs typisieren `test/` nicht,
  also meldete nichts den Fehlschritt. Port ergänzt, XP
  wird jetzt aufgezeichnet statt verworfen.
- **`playerLifecycleRuntime` ×1** — `expected 2 to be 1` auf
  LEVEL: die gemeinsame Kurve setzt L2 auf exakt 100 XP
  (`xpThresholdForLevel(2)`), ein PvP-Kill gibt 100. Der
  Test erwartete den Stand der alten Flachformel. Erwartung
  auf 2 korrigiert, Begründung im Test.
- **`LevelSunOwnership` ×1** — der Aurelia-Builder war auf
  `createLevelSun({extent: AURELIA_PLAYABLE_HALF, mapSize:
  4096})` umgestellt worden (Commit bd383d4, ein Commit nach
  dem der das Gegenteil dokumentiert hatte): eine
  9 800-m-Welt an EINER Shadow-Map ≈ 0,42 Texel/m gegen ~21
  des kamera-folgenden Global-Sun — 50× schlechter, und
  `createLevelSun` RELEAST die globalen Shadows. Die
  gepinnte, gemessene Entscheidung (manueller, nicht
  castender Sun + Global-Sun) aus cda53f6 wiederhergestellt,
  Arxithmetik-Kommentar auf die echten 9 800 m korrigiert.
- **`TerrainHeightProvider.shiftGuard` ×4 + 574 s** — der
  eigentliche Fund: ein Foundation-Layer-**Performance-Bug**,
  kein Test-Problem. `buildRegularGridSampler` war für JEDES
  PlaneGeometry tot, aus zwei Gründen: (1) `candidate =
  columns + 1` nach einer Schleife, die `columns` already auf
  die größte Quadrat-Seite laufen lässt — 81 Vertices ergaben
  candidate 10, 10² ≠ 81 → null; (2) der Regularitäts-Check
  verglich jeden Vertex mit seinem Nachbarn und verlangte
  Abstand ≤ 1e-4 — jeder echte Gitterabstand (50 m auf der
  Editor-Terrain-Fläche) fällt durch. Jeder Bake fiel in den
  65²-Nearest-Grid-Fallback: ~10⁸ Bucket-Probes, **109 691 ms**
  im Profil, 95 s pro Test, und ein Multi-Sekunden-Freeze
  pro Terrain-Pen-Edit im Editor. Behoben: `candidate` ist
  jetzt `floor(sqrt(count))`, und der Check verifiziert
  gleichförmigen Pitch gegen die Bounds (was das Docblock
  immer versprach). Bake: **6 ms**. Ein Test, der noch nie
  gelaufen war (er steckte im Timeout-Set), hatte eine
  falsche Erwartung an `dispose()` — auf den echten Vertrag
  korrigiert (dispose leert Grid UND Base-Provider).
- **`SoulstoneStationUI` ×7** — zwei Test-Defekte, kein
  Produkt-Fehler: (1) die Cooling-Station-Erwartung verlangte
  ALLE Buttons inklusive ✕ disabled — ein Modal, das man
  nicht schließen kann, ist eine Falle; auf die
  Aktions-Buttons eingegangen und ✕-bleibt-offen gepinnt;
  (2) ein fehlschlagender Assertionswurf ließ das Panel im
  `document.body` zurück, und jeder Folgetest fand dessen
  DISABLEDEN FUSE-Button zuerst — die restlichen sechs
  Fehler waren diese Vergiftung. `afterEach` räumt den Body.

**Suite-Status: 356/356 Dateien, 2 927/2 927 Tests grün**
(`test/client`, `test/server`, `test/shared`,
`test/network`), 130 s Gesamtlauf, `npm run type-check`
sauber, Doctrine-Gate 0 Fehler. Das ist der erste komplett
grüne Vollauf dieser Session.

---

## Nachschrift — 2026-10-10, nachmittags: Waypoints-Blockade gelöst + Verdant-Deep-Korridor entfernt

**Waypoints-Import.** Die sechs blockierten Laufzeit-Suiten
(Coordinator, RespawnAltitude, gameModeContextSetup, …) hingen
an einem Import-Specifier: `@shared/contracts/src/gameplay/
frontier-waypoints`. tsc akzeptiert ihn über die Wildcard-Pfade
im Client-Tsconfig, der **Vitest-Alias ist aber exakt**
(`find: '@shared/contracts'` → `index.ts`) — sub-path imports
lösen dort nicht auf. Behoben durch den Barrel-Import
(`from '@shared/contracts'`, das Modul ist über
`gameplay/index.ts` bereits exportiert): 60 Runtime-Suiten,
300 Tests grün.

**Der Verdant-Deep-Korridor war unerreichbarer Inhalt.** Der
Placement-Test (`AureliaZonePlacement.test.ts`, mit dem Korridor
im selben Commit gelandet) schlug an: die vier Ost-Zonen
(briar-reach 13, deepwood-edge 14, elder-grove 16,
thicket-verge 17) stehen mit Dichte 0,51…0,96 **im
undurchdringlichen Dickicht**. Die Diagnose im Detail:

- Der Wurzelpfad: die Warte des Korridors wurde gegen
  `base = smoothstep(0.3, 0.95, nx)` autorisiert, bei dem die
  Dichte westlich von x ≈ 1500 **null** ist. Der Commit 01538aa
  (10.10., „the east-west gradient is the art direction", 3.200
  → 7.300 Bäume, dokumentiert und gemessen) änderte den Rampe
  auf `smoothstep(-0.45, 0.85, nx)` — der Wald wuchs nach
  Westen, und der Korridor ertrank darin.
- Eine Vollsuche nach begehbaren Discs fand **null** Kandidaten
  jeder Größe östlich von verdant-hollow (selbst bei 40 % der
  autoradien), also gab es keinen Ort, in den die Bezirke
  hätten verschoben werden können. Der Server hätte sie
  bewaffnet, die Spawner säßen im Dickicht (Nav-Netz
  blockiert), und kein Spieler käme je an.
- Entfernt: die vier Zonen (+ ihre vier Straßen-Segmente, die
  nur ihnen dienten), die `elder-grove`-Signatur in
  `frontier-zone-loot.ts` (der Gegenstand bleibt und fällt
  weiter zur Basisrate überall elite — das dokumentierte
  Verhalten). Die Population von 400 → 340, alle abgeleiteten
  Assertionsnachträge nachgezogen (Arming, ZoneDoubling,
  Newsfeed-Text sagt jetzt korrekt „23 districts"). Gespeicherte
  Mobs mit entfernten zoneIds in `lobby_1.json` sind harmlos:
  `GameSession.restorePackMobState` filtert nach bekannten Zonen.

**Die dritte Assertion des Placement-Tests war falsch
prämissiert.** Sie forderte die ganze Leash-Disc begehbar,
weil „ein Mob, der ins Dickicht läuft, nicht zurückfindet" —
aber Mobs kommen gar nicht hinein: das Nav-Netz markiert
Dickicht-Zellen als blockiert (`PathfindingSystem`'s
Terrain-Sampler, mit `isAureliaWalkable` verdrahtet). Die
Assertion scheiterte an vier stehenden Bezirken über 1–7 von
16 Kantenpunkten für einen nicht erreichbaren Fehlermodus und
sagte nichts über die beiden Ringe aus, die Erreichbarkeit
entscheiden. Ersetzt durch eine dokumentierte
Nicht-Assertion; Zentrum + Spawn-Envelope (die beiden echten
Prüfungen) bleiben.

Belege: Placement 2/2, aurelia-zones, frontier-items,
ZoneArming, ZoneDoubling, PackPopulationStability,
WorldPersistence, shared-Verträge 170/170, Frontier-Server-
Suites 71/71 — alle grün; `npm run type-check` sauber;
Doctrine-Gate 0 Fehler. Rot bleiben ausschließlich die
in-flight-Dateien der Parallel-Agenten (SoulstoneStationUI ×7,
Sun-Ownership ×1, TerrainShiftGuard ×4, QuestRuntime ×6 —
`ports.grantXp is not a function` —, playerLifecycle ×1).

---

## Nachtrag — 2026-10-04, 19:45: Punkte 1, 3, 10, 12, 21 nachgemessen

Diese fünf Punkte waren seit dem 03.10. ungeprüft. Alle fünf sind **am HEAD nachgemessen**, statisch
wie das Audit selbst (Importketten und Aufrufer, kein Lauf). Ergebnis: **kein einziger Statuswert
hat sich geändert.** Die Begründungen halten — mit zwei Korrekturen, die beide die Form und nicht
den Befund betreffen.

| # | Behauptung | Nachgemessen | Befund |
|---|---|---|---|
| 1 | SoA neben aktivem OOP | **bestätigt** | `EntityRegistry.ts:112` mit `Uint32Array`/`Int32Array`; `EntityManager.ts` hat weiter **155 Aufrufer** im Produktivcode; `DummyEnemySystem.ts` ist 295 KB. Das Nebeneinander ist real und groß. |
| 3 | Instancing für Props/Voxel/VFX, **null** für NPCs | **bestätigt, Ursache behoben 2026-10-05** | `InstancedMesh` in `AureliaInstancedProps`, `AureliaVoxelLayer`, `VFXMaker`, `VFXSystem`, `ShowcaseLandscape`, `SkyIslands`. In `FrontierPackPresenter` stand `new THREE.Mesh(...)` pro Mob (`:430`) und der Docblock erklärte das zur Designentscheidung: *„The real prefab is a Phase 3 follow-up."* **Das war die Fehlannahme** — `renderData` hatte kein Feld, in dem ein Prefab-Name stehen konnte. Jetzt `visualPrefab: string \| null` auf `PackMobArchetype`. |
| 10 | Terrain vorbildlich, Assets lecken | **bestätigt** | `GltfModelCache.ts:81/84/87` — `cache`, `pending` und `reports` sind drei unbeschränkte `Map`s, die Dispose-Helfer (`:490`) werden nicht für Eviction benutzt. `ResourceManager.soundCache` (`:47`) unbeschränkt. **Kein globales GPU-Budget** (null Treffer). Dagegen `PathfindingSystem.ts:668` ein echter LRU. Beide Hälften stimmen. |
| 12 | Canvas-Sprite pro Text, kein Atlas | **bestätigt** | `AureliaFrontierWorldBuilder.ts:118-142` — `createLabelSprite` erzeugt pro Label ein eigenes `CanvasTexture` + `SpriteMaterial`. Welt-Raum-Labels existieren (`:580`, `:718`). |
| 21 | FEHLT, WebGL2 | **bestätigt, aber unpräzise** | `navigator.gpu` / `GPUDevice` / `drawIndexedIndirect` / `mapAsync(`: **null Treffer** im Produktivcode. `THREE.WebGLRenderer` bei `Renderer.ts:12`. Der Status „kein WebGPU" stimmt. Siehe die Korrektur unten. |

### Korrektur 1 — Punkt 21 ist nicht „FEHLT", sondern das Audit-Muster „gebaut und nicht angeschlossen"

Das Audit hat bei den Punkten 7, 14, 20, 23 und 27 ausdrücklich erkannt, dass „fehlt" dort eigentlich
„gebaut und nicht angeschlossen" heißt — dieser Befund steht ganz am Ende dieses Dokuments als wichtigste
Aussage. **Auf Punkt 21 trifft er inzwischen genauso zu, wurde aber nicht angewandt.**

Es existieren vier ausgearbeitete, getestete GPU-Module:

| Modul | Bytes | Zustand |
|---|---|---|
| `foundation/gpu/StagingRingBuffer.ts` | 19445 | gebaut, unbenutzt |
| `foundation/gpu/IndirectDrawPlan.ts` | 13384 | gebaut, unbenutzt |
| `foundation/gpu/GpuCullingWGSL.ts` | 9915 | gebaut, unbenutzt — **eine echte WGSL-Compute-Shader-Quelle** |
| `foundation/gpu/FrustumCuller.ts` | 13358 | gebaut, unbenutzt |

Sie sind in `docs/UNWIRED_PRIMITIVES.md` als **bewusste Entscheidung** festgehalten, und
`test/core/gpu/UnwiredPrimitives.test.ts` sichert das ab: der Test prüft per AST, dass kein
Produktivcode sie importiert, und läuft sofort rot, sobald der erste echte Aufrufer auftaucht. Er ist
aktuell grün (9/9).

Der eigentliche Blocker ist damit nicht mehr „die Primitive fehlen", sondern **„es gibt keinen
WebGPU-Renderer"**. Das ist dieselbe Verschiebung wie bei Punkt 7 (Router gebaut, Kugel-Filter
statt Grid) und Punkt 23 (`DriverOcclusionPass` existiert, `frustumCulled=false` bleibt). Die
Kompaktliste führt Punkt 21 weiterhin als `FEHLT` mit dem Vermerk „Partikel + Crowd komplett CPU" —
das stimmt für den Frame-Pfad und unterschlägt, dass der Nachwuchs da ist.

**Konkret:** Punkt 21 ist von `FEHLT` nach **TEILWEISE** zu verschieben, mit derselben Begründung
wie bei 1 und 3. Die Absicht, es **nicht** zu bauen, bleibt davon unberührt (siehe „Was bewusst
nicht gebaut werden sollte") — die CPU-Variante ist weiterhin die richtige Wahl. Nur die Diagnose
wird präziser: der Aufwand liegt in einem WebGPU-Renderer, nicht in den Primitiven.

### Korrektur 2 — Zeilennummern und Pfade sind überholt

Jeder geprüfte Pfad ist gewandert. Wer der Begründung folgt, findet heute nichts:

| Audit sagt | Tatsächlich |
|---|---|
| `render/Renderer.ts:33` | `2-systems/render/Renderer.ts:12` |
| `AureliaFrontierWorldBuilder.ts:114` | `AureliaFrontierWorldBuilder.ts:118` |
| `assets/GltfModelCache.ts` | `2-systems/gameplay/systems/assets/GltfModelCache.ts` |
| `frontier/FrontierPackPresenter.ts` | `2-systems/gameplay/systems/frontier/FrontierPackPresenter.ts` |
| `assets/ResourceManager.ts` | `2-systems/gameplay/systems/assets/ResourceManager.ts` |

| Status | Anzahl | Punkte |
|---|---|---|
| GUT | 5 | 2, 5, 9, 13, 25 (Kern) |
| TEILWEISE | 16 | 1, 3, 7, 10, 12, 15, 16, 18, 19, 21, 22, 24, 26, 28, 30 |
| FEHLT | 9 | 4, 6, 11, 14, 17, 20, 23, 27, 29 |

> **Diese Zählung ist der Stand vom 2026-10-03 und ist überholt.** Nachgemessen am 2026-10-04:
> 9, 23, 26 und 27 sind **erledigt** (siehe „Erledigt seit diesem Audit"), 7 ist implementiert und
> wartet auf Messung, und **25 ist von TEILWEISE nach FEHLT gefallen** — der Kompressor hat keine
> Aufrufer. Die Zahlen oben bleiben als datierter Ausgangspunkt stehen; wer nachzählt, benutzt die
> Korrekturen im Text.
>
> **Nachtrag 19:45:** 21 ist von FEHLT nach TEILWEISE verschoben ( vier fertige Primitive, unbenutzt
> und per Tripwire festgehalten). Damit stimmt die TEILWEISE-Zahl oben nachträglich; siehe den
> Nachtrag am Dokumentanfang.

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

### 2. Spatial Hash Grid & Tick-Throttling — GUT, mit einer bereinigten Umgebung · 2026-10-05

> **Nachtrag zum Vorfeld, nicht zum Befund.** Dieser Punkt selbst ist unverändert GUT: echte
> SoA-Linked-List, 3-Tier-Throttling, zellbasierter Sleep/Wake. Der Grund, warum er hier trotzdem
> steht, ist ein Fund, den die Suche nach "welche Systeme sind gebaut und nicht verdrahtet"
> zutage gefördert hat und der genau diesem Muster folgt:
>
> `SimulationKernel` führte ein Feld `interpolationSystem`, belegt mit `{ interpolate: () => {} }`.
> Der einzige Leser, `EntityRenderer.update()`, rief `.update()` darauf auf. Das Feld behauptete
> also eine Integration, die es nicht gab, **in einer Form, die beim ersten Kontakt geworfen
> hätte** — und der Pfad lief nie, weil `EntityRenderer.update()` genau einen Aufrufer hat
> (`EngineBootstrapper.ts`, nicht auf dem Default-Boot-Pfad).
>
> Behoben, nicht kaschiert: das Feld ist weg, weil ein Simulations-Kernel nicht wissen sollte,
> dass etwas rendert. Der Port (`InterpolationPort`) sitzt jetzt auf dem **Verbraucher**, in
> derselben Schicht wie die Klasse, die ihn erfüllen würde — `EntityRenderer.setInterpolationSystem`.
> `null` ist der ehrliche heutige Zustand und zugleich die richtige Render-Antwort (roher
> Read-Buffer). Die echte `InterpolationSystem` ist weiterhin nicht verdrahtet, und das ist jetzt
> eine sichtbare Aussage statt einer Behauptung.
>
> **Beleg:** `test/client/render/EntityRenderer.interpolationPort.test.ts` — 6 Fälle,
> mutationsgeprüft (der Port wird ignoriert → 2 rot). Der Test prüft **auch, dass das Feld weg
> ist**: eine entfernte Fähigkeit braucht eine Assertion, dass sie fort ist.

Der beste Punkt der Engine.

- **Echte Hash-Struktur:** `FrontierCrowdSystem.ts` — 33×33-Grid, `cellHeads: Int32Array(1089)` + `cellNext: Int32Array(2048)` Linked-List, fensterrelativ zum Authority-Origin, Null-Allokation pro Frame, eigener Chain-Audit inkl. Zyklenerkennung.
- **Throttling:** `DummyEnemySystem.updateSpatialTiers()` — Tiers `active`/`reduced`/`dormant`, Refresh nur alle `SPATIAL_REFRESH_INTERVAL`. Der `reduced`-Zweig tickt mit Akkumulator und frischt A* alle 0.9–1.3 s auf. Dormant-Cut ist **Distrikt-Durchmesser**, nicht flache 100 m.
- **Cell-basierter Sleep/Wake:** `SimulationActivationSystem.ts` — Distanztest **pro Zelle**, nicht pro Entity. `setCellActive` → `ai.data.sleeping = !active`, `physics.data.sleeping`, `cancelAIControllerPath(...)`, `mesh.userData.spatialSleeping`.
- **Frustum:** `VisibilitySystem` mit `Frustum` + `Matrix4` pro Zelle.
- **Vision-Cap:** `FrontierVisibilitySystem` — `candidateIds: Uint32Array(1024)`.

**Die Schwachstellen (2026-10-09 korrigiert — zwei Befunde waren falsch):**
- Drei parallele Spatial-Strukturen. `SpatialGridSystem` ist `Map<string, SpatialCell>` mit `Set<string>` und `THREE.Box3` pro Zelle, `update()` iteriert **alle** Entities mit String-Hash-Vergleich → O(n) global. Dessen Dateikopf sagt selbst: *"a debug/overlay structure, not a hot-path one"*.
- ~~`SpatialPartitionSystem` (`cellSize = 16`, `syncInterval = 0.1`) ist ein totes Duplikat zu `SpatialGridSystem` (`cellSize = 64`).~~ **Falsch.** `SpatialPartitionSystem` ist kein Duplikat und nicht tot: es ist die Struktur **mit** der räumlichen Abfrage (`queryRadius`, `getRelevantEntityIds`, `updateEntry`, `markUsed`), wird in **beiden** Bootstraps konstruiert (`EngineBootstrapper.ts:331`, `EngineBootstrapCore.ts:307`, je `new SpatialPartitionSystem(16)`), über `EngineRuntimeApi.getSpatialPartitionSystem()` exportiert und von `CharacterActorSystem.collectCandidateIds` konsumiert (`game/CharacterActorSystem.ts:213` — die räumliche Kandidatenauswahl gegen `detectionRange + 4` statt der Volliteration). Die räumliche Branch ist in der Bootstrap-Verdrahtung dormant, weil `phase3-gameplay.ts:161` `profiles: []` übergibt — verdrahtet, aber ohne Profile inaktiv, was anderes ist als tot. Die Audit-Verwechslung kam von den ähnlichen Namen: das „debug/overlay"-System ist `SpatialGridSystem`, das Abfrage-System ist `SpatialPartitionSystem`.
- ~~`SpatialGridSystem` hat **keine `queryRadius`-Methode** — alle Konsumenten laufen über Zell-Iteration.~~ **Falsch zugeordnet.** Kein `queryRadius` auf `SpatialGridSystem` stimmt, aber der Konsument (`CharacterActorSystem`) läuft eben NICHT über Zell-Iteration — er läuft über `SpatialPartitionSystem.getRelevantEntityIds`, wenn Profile existieren. `SpatialGridSystem` ist die Overlay-Struktur, deren Fehlen einer Abfrage-Methode niemand vermisst, solange er nicht den Hot-Path bedient.
- ~~**Was tatsächlich bleibt:** `phase3-gameplay.ts` übergibt `profiles: []`, also läuft die Kandidatenauswahl für Character-Actors im gebooteten Spiel über die All-Entities-Fallback (`CharacterActorSystem.ts:220`) — die `O(n)`-Iteration, die die räumliche Struktur vermeiden sollte.~~ **Geschlossen 2026-10-09** — die Profile selbst sind noch nicht authored (Gameplay-Datenarbeit, keine Code-Lücke), aber der *Kosten* der leeren Verdrahtung ist weg: `collectCandidateIds` kehrt bei `profiles.length === 0` sofort zurück (`CharacterActorSystem.ts:213`), statt jede Entity zu holen und an `resolveProfile` zu verwerfen. **Beleg:** `test/client/gameplay/CharacterActorSystem.profiles.test.ts` (4 Fälle), mutationsgeprüft: Early-Out entfernt → die Fallback-Iteration läuft wieder (Test rot); Partition-Query deaktiviert → Test rot.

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

### 4. Vertex Animation Textures — ~~FEHLT~~ · **vertagt, mit Auslöser und Begründung** · 2026-10-05

> **Diese Erstfassung hat Punkt 4 mit Punkt 3 zu einer einzigen Aufgabe erklärt** — „ohne
> GPU-Skinning kann man keinen instanzierten, animierten Crowd bauen" — und damit die richtige
> Reihenfolge für den falschen Zielzustand ausgegeben. Die Kopplung folgt der Annahme, das Ziel
> seien animierte Charaktere. Das Ziel ist es nicht.

**Nachgemessen am HEAD, mit Zahlen statt Argumenten:**

| Frage | Zahl | Wo |
|---|---|---|
| Wie viele Mobs sind es **insgesamt**? | **170** | `aurelia-zones.ts`, Summe über 10 Zonen |
| Wie viele Slots hat der Server? | **256** | `frontier-pack.ts:25` |
| Wie viele Meshes pro Mob? | **eines** | `FrontierPackPresenter.ts:430`, gecacht nach Slot |
| Wo kommen die "~20 Meshes pro Gegner" her? | am `DummyEnemySystem`-Rig in `EntityRenderer` | nicht am Pack-Pfad |

170 Draw Calls für die **gesamte** Mob-Bevölkerung der Welt. Das ist eine Zahl, die man nicht
einmal bemerkt. VAT ist eine Technik, um **tausende** animierte Charaktere in einen Draw Call zu
quetschen. Der Bedarf dafür ist um drei Größenordnungen größer als der Bestand.

**Und die Messung, die die ganze Argumentation dreht:** `docs/BASELINE_FLYTHROUGH_TRIANGLES.md`
misst bei 4 M sichtbaren Dreiecken **1,1 fps, GPU-bound zu 99 %**, CPU 10,47 ms. Das Frame ist
Vertex- und Füllrate, nicht Submission. Der gesamte Einsparraum von Punkt 3 wäre ein Bruchteil
von 0,1 ms in einem 900-ms-Frame.

**Die Regel, die aus dieser Korrektur folgt:** *Keine Technik wird nach ihrer eigenen
Voraussetzung beurteilt.* „Ohne VAT kein instanzierter Crowd" ist richtig und irrelevant für eine
Welt, die 170 Boxen hat. Ein `InstancedMesh` braucht keine Animation — Punkt 3 ist **ohne** Punkt
4 schließbar, und Punkt 4 ist erst dann eine offene Rechnung, wenn ein echtes Prefab existiert.
Der Marker im Code sagt das seit Monaten unverändert: *„The real prefab is a Phase 3 follow-up."*

**Was fehlt, bleibt unverändert:** null Treffer für VAT, AnimationBaker, Bone-Texture, Skinning;
null Shader-Dateien im Repo. Und es bleibt eine Lücke — nur keine, die diese Woche etwas kostet.

**Auslöser für die Wiederaufnahme, wörtlich:** *sobald `FrontierPackPresenter` ein Prefab statt
einer Box zeichnet.*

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

**Das Leck (2026-10-09 geschlossen):** Der LRU existiert nur für Pathfinding —
und die Asset-Caches waren unbeschränkt.
- `PathfindingSystem.ts` — echter LRU via Insertion-Order (`pathCache.delete(this.pathCache.keys().next().value)`), korrekt, plus `clear()` an 4 Stellen.

> **Nachtrag 2026-10-09 — die Asset-Seite ist geschlossen.** Das Leck
> war real, und der Wachstumstreiber war banal:
> `createBestAvailableInstance` feuert für jeden ungeladenen Key ein
> `loadGltfModel` an, und jeder Key ohne `.glb` — also die meisten, die
> Bibliothek ist prozedural — schreibt einen `missing`-Report, den nie
> jemand entfernt. Über eine lange Session wachsen die Maps mit der
> Key-Zahl des Levels, nicht mit dem authored-Set.
>
> - `GltfModelCache.ts` — `cache` und `reports` sind jetzt
>   `BoundedCache`-Instanzen (eigene Klasse in derselben Datei):
>   insertion order = recency, ein Read re-insertet, bei Cap wird der
>   LRU evicted. `cache` evicted mit `disposeEntry` — exakt die
>   Geometrie-/Material-/Textur-Entsorgung, die
>   `clearGltfModelCache` bei Teardown macht, jetzt auch pro Eviction
>   (Cap 32). `reports` ist FIFO-bounded bei 512 (reine Daten, kein
>   GPU-Risiko). `pending` war nie ein Leak: ein Key wird im Moment
>   des Load-Endes gelöscht, die Map-Größe ist die Zahl der
>   gleichzeitigen Loads, nicht der jemals gesehenen Keys.
> - `ResourceManager.ts` — **Korrektur des Audits:** `soundCache` war
>   nie unbegrenzt. `unloadResource` löscht den Eintrag beim GC
>   (refCount 0 + `unloadDelayMs` abgelaufen, alle 0,5 s), `dispose()`
>   räumt auf. Der Audit-Befund „ebenfalls unbegrenzt" ist überholt.
> - Diagnostik: `getGltfModelCacheStats()` — `cachedModels`,
>   `pendingLoads`, `reports`, `modelEvictions`. Ein steigender
>   `modelEvictions`-Zähler bei vollem Cache ist der churn, den die
>   Grenze kappt.
> - **Beleg:** `test/client/gameplay/assets/GltfModelCache.eviction.test.ts`
>   (9 Fälle): BoundedCache-Policy (Cap, LRU-Refresh, Refresh-per-set,
>   onEvict-nach-Entfernung, Eviction-Zähler) plus Integration über den
>   echten `loadGltfModel`-Pfad mit gestubtem `fetch` — die
>   `historyApiFallback`-Antwort für 600 missing Keys (Reports ≤ 512,
>   ältester evicted) und ein minimal gültiges GLB für die Modell-Cap
>   (32 gehalten, 5 Evictions, evicted Keys fallen zurück auf das
>   prozedurale Template). **Mutationsgeprüft:** LRU-Refresh entfernt →
>   2 Tests rot; Eviction-Schleife entfernt → 9/9 rot.
>
> **Was bleibt:** kein globales GPU-Budget über alle Ressourcen hinweg
> (GltfModelCache, AssetLoader, SurfaceTextureLibrary …). Jede einzelne
> Map ist jetzt bounded; die Querschnitts-Summe ist weiterhin offen.

---

## TEIL 2 — Gameplay-Systeme

### 11. Vector Flow Fields — ~~FEHLT~~ · **Geschlossen 2026-10-09**

> **Nachtrag 2026-10-09:** gebaut, in `PathfindingSystem` selbst (das Grid
> gehört ihr; ein zweiter Owner desselben (x,z)→Kosten-Mappings wäre ein
> `duplicate-mapping-ownership`-Verstoß) — langform in
> `docs/SESSION_HANDOFF_2026-10-05.md` §8. Kurzform:
>
> - **Dijkstra vom Ziel** (`_computeFlowField`): ein Sweep preist jede Zelle,
>   ein zweiter faltet den billigsten Nachbarn in den Abwärtsschritt
>   (`stepX/stepZ: Int8Array`). Deterministisch: DIRS-Reihenfolge,
>   Heap-Tiebreak auf Zellindex, First-Cheapest im Fold.
> - **Graduierung** (`FLOW_FIELD_GRADUATION_MISSES = 2`): ein Agent mit
>   einzigartigem Ziel bleibt auf A* — die Dijkstra preist das ganze Grid,
>   A* nur den Korridor. Der zweite Cache-Miss zum selben Ziel ist der
>   Beweis, dass das Ziel geteilt ist (N Mobs → ein Feld statt N A*-Runs
>   pro Repath-Tick). Das Feld wird **nach** dem eigenen Pfad des Agenten
>   gebaut, der die Graduierung auslöst.
> - `flowDirection(start, end)` — O(1)-Steering-Antwort für Crowd-Mitglieder
>   ohne Wegpunkt-Liste.
> - **Invalidierung** zusammen mit dem Pfad-Cache (`markBlocked`,
>   `rebuildFromStaticColliders`, `destroy`) — ein Feld preist Zellen, die
>   nach einem Grid-Edit nicht mehr begehbar sind.
> - Diagnostik: `flowFieldSize/Hits/Builds` in `getStaticGridDiagnostics()`.
>
> **Beleg:** `test/client/engine/gameplay/systems/PathfindingSystem.flowField.test.ts`
> (9 Fälle), mutationsgeprüft: Feld-Lesezugriff deaktiviert → Graduierungstest
> rot; Invalidierung entfernt → Invalidierungstest rot. 180/180 Gameplay-Tests
> grün.

Was da war, ist **A\* pro Entity** mit Cache:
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

### 16. Bit-Packed Affix-System — **AUDIT-FALSCH, aber die Lücke wurde gefunden und geschlossen** · 2026-10-04

> **Die Erstfassung dieses Punkts ist an der Prämisse gescheitert, nicht an der Umsetzung.** Sie
> behauptete: „Item-Daten gehen als JSON über die Leitung, mit vollen Affix-Listen pro Drop-Event,
> und Loot-Filter sind Objekt-Vergleiche." Nachgemessen:
>
> - **Affixes gehen nicht über die Leitung.** `FrontierLootDrop` deklariert `affixes?: string[]`
>   (`FrontierPackRuntime.ts:154`), aber `createLootRoller` (`FrontierLootTable.ts:190-195`)
>   konstruiert ausschließlich `{ itemId, quantity, position, worldObjectId }`. Das Feld wird
>   **nie befüllt**. Dasselbe gilt für `enhancementLevel`, `isCorrupted` und `sourceTableId`.
> - **Der Affix-Roll passiert clientseitig beim Aufheben** — `rollLootAffixes` wird von
>   `FrontierLootService.ts:342` aufgerufen, nie vom Server.
> - Der Server liest die Felder trotzdem (`GameSession.ts:2230-2232`, mit `?? 'loot_low'` als
>   Fallback) und schreibt sie in den Item-Sack (`ServerInventoryWriter.ts:102`). Die Kette ist
>   vollständig gebaut und an ihrem Ursprung leer.
>
> **Für das Bit-Packing selbst wäre es billiger als BigUint64, aber es gibt nichts zu packen.**
> Es gibt genau 6 Affixes (`FrontierLootContract.ts:54-61`) und `rollLootAffixes` zieht ohne
> Ersetzen (`pool.splice`), also ist die Menge eine echte Teilmenge von 6 Elementen → **6 Bit, ein
> Byte** statt eines String-Arrays. Das ist die richtige Kodierung — aber sie gehört in einen
> Kanal, den es nicht gibt.

**Der eigentliche Befund ist ein Gameplay-Bug, kein Performance-Thema — mit einer Korrektur an mir selbst:**

`FrontierLootDrop.enhancementLevel` trägt eine ausführliche Begründung, warum der Roll beim Tod
statt beim Aufheben passiert: *„Rolling again at pickup would mean a player could reroll by walking
away and coming back."* Der Affix-Roll passiert tatsächlich beim Aufheben (`FrontierLootService.ts:342`),
clientseitig — also ist er genau das, was die Begründung verhindern will. **Loot ist rerollbar.**

**Was ich zuerst falsch benannt habe — zweimal, und die zweite Korrektur ist die wichtige:**

1. Ich hatte als Ursache genannt, `attemptSmithRoll` habe null Produktionsaufrufe. Falsch: es ist der
   **Amboss-Roll (+1..+12)** (`FrontierSmithRoll.ts:2`), nicht der Drop-Roll, und seine null Aufrufe
   sind **dokumentiert und beabsichtigt** (`FrontierSmithRoll.ts:19-27`: *„the wiring that feeds it is
   deliberately absent rather than faked"*).
2. Ich habe daraus geschlossen, **Loot sei rerollbar**. **Das ist ebenfalls falsch.** Der Affix-Roll
   passiert beim Tod, nicht beim Aufheben: `handleEnemyKilled` → `rollDrop`
   (`AureliaFrontierRuntimeDirector.ts:1884`), und der Grant ist **explizit verzögert**
   (`{ deferGrant: true }`, Kommentar Z1874-1878: *„The roll decides what dropped; it does NOT hand it
   over… Rolling and granting in the same breath is what would have produced two war scythes"*). Der
   Roll passiert also **einmal**, das Ergebnis reist am Boden-Drop mit. Der Schutz funktioniert.

**Was tatsächlich übrig bleibt, und es ist viel kleiner:**

Es gibt **zwei unabhängige Loot-Systeme**, und nur eines davon ist serverautoritativ:

| | Pack-Mob-Drop | Elite-/Consumable-Drop |
|---|---|---|
| Ort | `server/src/actor/FrontierLootTable.ts` | `client/src/.../FrontierLootService.ts` |
| Autorität | Server | Client |
| Affixes | **keine** | 1..2, beim Tod gerollt |
| Grant | Welt-Objekt zum Aufheben (`_placeLootDrop`) | verzögert auf den Boden-Drop |

Der einzige konkrete Befund: **`_placeLootDrop`'s Metadaten-Zweig ist toter Code.** Er persistiert
`enhancementLevel`/`isCorrupted`/`affixes`/`sourceTableId` nur wenn `drop.enhancementLevel !== undefined`
(`GameSession.ts:2244`) — und `createLootRoller` setzt nur vier Felder. Der Zweig kann nie laufen.
Sein Kommentar beschreibt einen Schutz gegen Rerollen, den es hier nicht braucht (dieser Pfad hat
keine Affixes) und den der andere Pfad korrekt hat.

Das ist kein Reroll-Bug. Es ist eine Phase-4-Mechanik, die nie angeschlossen wurde, plus zwei
 loot-Systeme mit zwei Autoritäten — was die interessantere Frage aufwirft, aber eine
Architekturentscheidung ist und keine Audit-Position.

### Was am 2026-10-04 gebaut wurde

**Die tatsächliche Lücke war kein Reroll, sondern ein Paritätsloch.** Die Affix-Mechanik hängt an
`DUMMY_ENEMY_KILLED`, das nur der lokale `DummyEnemySystem` emittiert
(`DummyEnemySystem.ts:4443`; `bootstrapClientRuntime.ts:1680`: *"Kills in singleplayer come from the
client"*). Im Mehrspieler simuliert der Server den Pack, das Event feuert nie, und ein Elite droppte
ein Plain-Item. **Die Affix- und Brand-Mechanik war Singleplayer-only.**

| | Singleplayer | MP, vorher | MP, jetzt |
|---|---|---|---|
| Affixes auf Elite-Gear | 1..2 | **keine** | 1..2 |
| Plus-Level / Corruption | nur Amboss | — | nur Amboss (unverändert) |
| Gold-Bonus Elite | ja | nein | **nein, bewusst offen** |
| Unabhängiger Consumable-Roll | ja | nein | **nein, bewusst offen** |

1. `packages/shared-contracts/src/gameplay/frontier-loot.ts` — Affix-Universe, **Bitordnung**,
   `encode`/`decode`, der Draw und `isFrontierAffixableItem`. Sechs Affixes ohne Duplikate → ein Byte.
   Ein Drift-Guard prüft über 300 Seeds, dass der Client-Draw exakt das Shared-Resultat liefert.
2. `createLootRoller` rollt für **Elite-Gear** jetzt Affixes und hängt sie als
   `{ enhancementLevel: 0, isCorrupted: false, affixes, sourceTableId }` an den Drop. Damit greift der
   seit Phase 4 existierende, aber nie erreichte Zweig in `_placeLootDrop` (`GameSession.ts:2244`)
   zum ersten Mal. Die Kette dahinter — `_readDropMetadata` validiert und credittet — war bereits
   vollständig.
3. **Nicht gemacht, und benannt:** der Gold-Bonus und der unabhängige Consumable-Roll aus
   `FrontierLootService.rollEliteDrop`. Das sind Loot-Tabellen-Entscheidungen, keine fehlende
   Verdrahtung — sie zu bauen wäre eine Difficulty-Änderung.

`enhancementLevel: 0` ist bewusst nicht „kein Level": `ServerInventoryWriter` behandelt ein fehlendes
Level als stackbares Plain-Item und ein vorhandenes als eigene Instanz. Ein affixiertes Schwert muss
eine eigene Inventarzeile sein, sonst stapelt es sich mit einem plainen und die Affixes gehören
whichever zuerst aufgehoben wurde.

**Punkt 16 selbst bleibt inhaltlich offen** und seine Prämisse weiterhin falsch: es gibt keinen
Loot-Kanal, auf dem die Bit-Maske transportiert würde. Die Kodierung liegt jetzt bereit, ungenutzt.

**Nicht angefasst**, weil der Fix in `client/src/2-systems/gameplay/systems/frontier/` liegt, wo
parallel gearbeitet wird, und weil er das Verhalten des Aufnehmens ändert.

**Original-Bewertung der Erstfassung:** „Affix-Roll + Auflösung existieren, Kodierung ist
JSON-Array; kein `BigUint64`" — zutreffend, aber gegen eine Leitung, die es nicht gibt.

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

### 17. Server-Side Fog of War — ~~FEHLT~~ · **Geschlossen 2026-10-05**

> **Die Erstfassung dieses Punkts ist an einer falschen Prämisse gescheitert.** Sie schrieb: „Der
> Server filtert nach Distanzkugel, nicht nach Sichtbarkeit. Zwei Spieler 70 m auseinander mit einer
> Festungsmauer dazwischen replizieren Positionen und HP vollständig. Das ist ein Wallhack."
>
> Die Beobachtung stimmte. Die Ursache war nicht eine fehlende Fähigkeit, sondern **eine
> überkorrigierte Regel**: `shouldInclude = isPlayerEntity || isEntityRelevantToPlayer(...)`. Ein
> Spieler-Entity übersprang die Distanzprüfung **vollständig** — nicht, weil Sichtbarkeit geprüft
> werden sollte, sondern weil die Regel aus einem anderen Bug entstanden war (zwei Spieler in
> verschiedenen Zonen wurden auf einer 1024-m-Map nie repliziert). Die Sichtbarkeitsprüfung war
> nie das Problem; **es fehlte die zweite Bedingung.**

**Was gebaut wurde** — `server/src/snapshot/ServerVisibility.ts`:

- **`VisibilityProbe`** — ein Raycast pro Paar, über eine strukturelle Port-Schnittstelle
  (`OcclusionRaycaster`), die `CollisionAuthoritySystem.raycast` strukturell bereits erfüllt.
- **`VisibilityMemory`** — ein Latch pro (Viewer, Target). **Kein Raycast-Filter pro Tick**, weil
  Abwesenheit im Snapshot nicht ausdrückbar ist: `ReplicationSystem.applySnapshots` erntet jede
  Entity, die im Payload fehlt. Ein pro Tick gefiltertes Entity wird auf dem Client **gelöscht**
  und beim Zurückkommen neu erzeugt — 60-mal pro Sekunde ein Aufblitzen. Occlusion startet deshalb
  einen **Timer** (1500 ms), keine Löschung.
- **`SERVER_VISIBILITY=0`** als Kill-Switch. **Default ist AN**, im Gegensatz zu
  `SNAPSHOT_ENTITY_DELTA` und `FRONTIER_PACK_AOI`: die beiden anderen sind Optimierungen und
  dürfen default aus sein, ohne dass jemand Schaden anrichtet. Dieser Schalter beseitigt einen
  Wallhack, und ein Sicherheitsfix, der default aus ist, ist ein Fix, der nie ausgeliefert wird.
- **`/status` → `serverVisibility`** mit `blocked`, `grantedByGrace` und `staticLayoutBoxes`.
  Letzteres ist Pflicht: eine Frontier, in der `blocked` dauerhaft null bleibt, ist entweder
  wirklich flach oder die Boxen fehlen im Layout — und diese beiden Fälle sind von hier aus
  nicht unterscheidbar.

**Die Geometrie war bereits da, und sie hatte es sogar dokumentiert.** `MapCollisionLayout.boxes`
ist für die Frontier `getAureliaStructureColliders()` — die Crownspire-Feste, die Stadtmauern, das
Palisadenzaun. Das Feld steht auf `blocksMovement: false`, und sein Docblock sagt wörtlich:

> *For a RAYCAST the same error is harmless: a wall that is 30 cm off still blocks a shot at a
> player standing behind it… So the geometry earns its LOS value immediately and its movement
> authority only once it has been verified.*

Diese Arbeit verbraucht genau die Hälfte, die als sicher ausgewiesen war. Das war der Grund,
warum das in einem Tag machbar war und nicht in einer Woche.

**Was es NICHT tut, und warum das nicht jetzt nachgezogen wurde:** Mobs. Die Mobs fahren auf
`FrontierPackSnapshot`, einem eigenen Kanal mit eigenem Per-Recipient-Router und eigener
Mitgliedschaftslogik (`reconcileMembership` läuft nur auf `full`). Ein Mob, dessen `h` bereits
unterdrückt wurde, würde bei Occlusion für einen Empfänger mit Default-HP wiederkommen. Das ist
eine zweite, eigene Änderung.

**Beleg:** `test/server/ServerVisibility.test.ts` (18 Fälle, Probe + Latch) und
`test/server/ServerVisibilityWiring.test.ts` (7 Fälle, treibt `broadcastWorldDelta` selbst und
liest die Bytes). **Beide mutationsgeprüft:** das Zurücksetzen des Filters auf die alte
Bedingung lässt 4 Tests fallen, ein Latch, der default „sichtbar" liefert, lässt 7 fallen.
991/991 Server-Tests grün.

---

### 21. WebGPU Compute Shaders — TEILWEISE (die Primitive liegen fertig da, der Renderer fehlt) · korrigiert 2026-10-04

> **Nachtrag.** Die Überschrift sagte einmal „FEHLT". Am 2026-10-04 nachgemessen gilt: **der Status
> stimmt, die Einordnung nicht.** Null WebGPU-Tokens im Produktivcode, `WebGLRenderer` bestätigt —
> aber es existiert inzwischen ein ausgearbeiteter, getesteter und **bewusst unbenutzter**
> WGSL-/GPU-Nachwuchs (vier Module, siehe Nachtrag am Dokumentanfang). Das ist dasselbe Muster wie
> bei 7 und 23. Der Blocker ist der WebGPU-Renderer, nicht die Primitive.

- Renderer ist klassisch: `new THREE.WebGLRenderer({...})` in `Renderer.ts`, `PS1Renderer.ts`, `MenuIdentitySystem.ts`, `EditorMenu.ts` u.a. `EngineBootstrapCore.ts` castet den Kontext explizit auf `WebGLRenderingContext | WebGL2RenderingContext`.
- `client/package.json` — `"three": "^0.152.0"`. Das ist die **WebGL-Linie**; WebGPU kam erst mit r167+.
- Null Treffer für `navigator.gpu`, `GPUDevice`, `drawIndexedIndirect`, `mapAsync(` **im Produktivcode**; `WGSL`/`TSL`/`GPUShaderStage` ebenfalls. Die WGSL-Quelle in `foundation/gpu/GpuCullingWGSL.ts` ist durch `docs/UNWIRED_PRIMITIVES.md` ausgenommen, weil sie die API dokumentiert, die sie noch nicht nutzen kann. `GpuTimer` nutzt `EXT_disjoint_timer_query_webgl2` — WebGL2-Timing, kein Compute.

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

### 24. Continuous Collision Detection (CCD) — **Geschlossen** (Hauptpfad sub-stepped; Audit war überholt)

> **Nachtrag 2026-10-09:** Der Audit-Befund „Im Hauptpfad ist die
> Lücke real" ist überholt. `CollisionAuthoritySystem.resolveMovement()`
> sub-stept jetzt: die Bewegung wird in Chunks von höchstens
> `PHYSICS_CONSTANTS.CCD_MAX_SUB_STEP = 0.35` aufgeteilt
> (`steps = ceil(travel / maxStep)`) und jeder Chunk läuft die volle
> Leiter (Heightfield, Y-Floor, Position, Axis-Slide, Dynamic-Escape,
> Origin) als `_resolveSingleStep`. Die Akkumulation ist die
> load-bearing Hälfte: `_resolveSingleStep` liefert den **akzeptierten
> Delta** des Chunks, nicht eine Position — ein Chunk, der an einer
> Wand stoppt, kürzt die restliche Strecke, statt sie am Ziel vorbei
> zu teleportieren. Derselbe 0.35-Wert wie `VoxelBodyPhysics`'
> `MAX_SUB_STEP`: der Slice-Solver wurde in die geteilten Konstanten
> promoted, genau wie der Audit es forderte.
>
> Ein 90-m/s-Projektil macht jetzt 5 Sub-Steps pro Frame statt einen
> 1,5-m-Sprung — die Body-Klasse, die einen 1–2 m dünnen Collider
> durchdringt, ist weg.
>
> **Beleg:** `test/network/CollisionAuthoritySystem.ccd.test.ts`
> (dedizierte Suite, 8 Fälle, grün) + `test/network/CollisionAuthoritySystem.test.ts`.
>
> **Was bleibt (anders als der Audit):** `RapierPhysicsKernel` hat
> weiter kein `setCcdEnabled` — aber Rapier ist nicht der
> Aurelia-Hauptpfad (die Bewegung autorität ist
> `CollisionAuthoritySystem`, siehe oben); der Rapier-Kernel ist die
> Minecraft-Slice-Physik.

Drei Systeme, unterschiedlich reif:

| System | CCD? |
|---|---|
| `RapierPhysicsKernel.ts` | **Nein.** Erzeugt `RigidBodyDesc` + `ColliderDesc`. `setCcdEnabled` / `ccdEnabled` / `.ccd` → **0 Treffer im ganzen Repo.** `world.step()` ohne Fixed-Timestep/Substep. Raycasts punktuell. — aber nicht der Aurelia-Bewegungspfad. |
| `CollisionAuthoritySystem.resolveMovement()` | **Ja.** Sub-stepped mit Delta-Akkumulation, `PHYSICS_CONSTANTS.CCD_MAX_SUB_STEP = 0.35`. Siehe Nachtrag oben. |
| `VoxelBodyPhysics.ts` (minecraft_slice) | **Ja.** `MAX_SUB_STEP = 0.35`, `steps = ceil(longest / MAX_SUB_STEP)`, Face-Snap. — der Ursprung des promote ten Werts. |

---

### 25. Network Delta-Compression & Snapshot-Interpolation — VERDRAHTET (default off) · 2026-10-04

> **Korrektur an der Erstfassung, und was daraus wurde.** Die Erstfassung bewertete Punkt 25 als
> „TEILWEISE, Kern fertig, per `const forceFull = true` abgeschaltet — ein Einzeiler". Das war
> **falsch**: `computeDelta` (`SnapshotBroadcast.ts:419`) hatte null Aufrufer, ein Wechsel auf `false`
> hätte nichts außer dem Zähler `forcedRefreshes` geändert, und `deltaMode` war nur ein Etikett.
>
> **Der eigentliche Blocker war nicht der Kompressor, sondern die Kodierung unveränderter Entities.**
> `ReplicationSystem.applySnapshots` (`ReplicationSystem.ts:258`) ruft `cleanupRemovedEntities` bei jedem
> nicht-leeren Snapshot auf und löscht jede Entity, die nicht im Payload steht. Ein Delta, das eine
> unveränderte Entity weglässt, löscht sie — 60 Hz, für jeden ruhenden Mob, jedes Prop und jeden Spieler.
>
> **Die Lösung ohne Vertragsänderung:** eine unveränderte Entity wird als `{ id, position }` gesendet —
> nicht weggelassen. `position` ist dabei **Pflicht**, weil `MultiplayerClient._toForcedNetworkSnapshot`
> mit `.filter((entity) => entity.position)` beginnt: ein Record ohne Position fällt schon dort raus und
> wäre danach genau die Abwesenheit, die als Löschung gelesen wird. Genau das war der Fehler in der
> ersten Fassung dieser Implementierung, und der Test dafür heißt
> *"always sends a position, because the client drops records without one"*.
>
> **Was es wirklich spart:** alles **nach** der Position. Ein ruhendes Entity kostet eine Position und
> sonst nichts; ein bewegtes Entity spart seine 27 anderen Felder. Der Gewinn ist also **modest** und
> konzentriert sich auf statische und ruhende Entities — eine bewegende Horde ist der Bit-Mask-Kanal
> (`FrontierPackSnapshot`), nicht dieser.
>
> **Eingeschaltet mit `SNAPSHOT_ENTITY_DELTA=1`.** Default aus zwei Gründen: die Suite war previously
> nicht grün, und dieser Pfad war noch nie in einem echten Lauf. Er hat Unit-Tests, aber keine
> Zwei-Browser-Messung.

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

### 27. OffscreenCanvas Main-Loop Separation — FEHLT, aber die Diagnose war falsch · korrigiert 2026-10-05

> **Die Erstfassung hat `new Worker(` als null Treffer gemeldet und daraus "gebaut und nie
> instanziiert" geschlossen. Die Instanziierung war inzwischen da — und die Schlussfolgerung war
> trotzdem falsch, nur eine Ebene tiefer.** Am HEAD nachgemessen:
>
> `ChunkSeedWorkerPool` wird konstruiert (`EngineBootstrapCore.ts:416`, `?chunks=0` als
> A/B-Schalter), und `new Worker(` existiert (`ChunkSeedWorkerPool.ts:146`). **Und `requestSeed`
> hat null Aufrufer** — in `client/src`, `server/src` und `test/`.
>
> Das ist nicht eine vergessene Aufrufstelle. Es gibt **keine Seed-Kette**:
>
> | was | Zustand |
> |---|---|
> | `deriveChunkSeed` | einziger Aufrufer ist der Worker selbst, der die Anfrage spiegelt |
> | `createChunkNoiseStream` | **null Aufrufer**, nicht einmal im Test |
> | `TerrainChunkPool` / `TerrainChunkStore` / `StreamedTerrain` | **null** Vorkommen von `seed` |
>
> Das gestreamte Terrain wird nicht aus Seeds erzeugt. `StreamedTerrain.ts:327` schreibt Geometrie
> direkt in die Puffer des Pools. Es gibt also keinen prozeduralen Chunk-Generator, in den ein
> Sektions-Seed hineingeht, und der Worker-Pool beantwortet eine Frage, die im Codebase niemand
> stellt.
>
> **Es wurde kein Aufrufer geschrieben, und das ist der Punkt.** Ein `requestSeed`-Aufruf im
> Terrain-Scheduler hätte kompiliert, hätte den richtigen Seed geliefert (beide Pfade ableiten
> denselben Wert, bauweise), und hätte die Zeile "erledigt" im Audit wahr im Wortlaut gemacht —
> bei einer Engine, die einen Worker-Thread eine Zahl berechnen lässt, die keinen Weltinhalt
> ändert. Das ist exakt der Fehler, den dieses Repo sich selbst als AGENTS.md §3 §1 notiert.
>
> **Was den Punkt tatsächlich schließen würde, in Abhängigkeitsreihenfolge:** (1) ein
> prozeduraler Chunk-Generator, der einen Sektions-Seed nimmt; (2) das gestreamte Terrain als
> Live-Pfad statt als privater der Flythrough-Demo — siehe Punkt 28, dessen Befund unverändert
> gilt; (3) erst dann hat `requestSeed` einen Aufrufer, den es wert ist.
>
> **Beleg:** `test/core/gpu/UnwiredPrimitives.test.ts` prüft jetzt, dass `requestSeed` keine
> Produktions-Aufrufstelle hat — **und als Positivkontrolle, dass derselbe Scanner die
> Konstruktion in `EngineBootstrapCore` findet.** Ohne die Kontrolle ist die negative Aussage
> nicht widerlegbar. Sie hat ihren Zweck beim ersten Lauf bewiesen: sie fing einen Scanner, der
> `new ChunkSeedWorkerPool()` nicht als Aufruf erkannte, weil es kein Property-Access ist.
> Ausführlich in `docs/UNWIRED_PRIMITIVES.md`.

**Was tatsächlich noch fehlt, unverändert:** Kein `OffscreenCanvas`, kein
`transferControlToOffscreen`. `GameLoop.ts` fährt weiter auf `requestAnimationFrame` im
Main-Thread. **Punkt 8** (`Atomics.*`, Worker für Physik/Pathfinding/AI, `worker_threads`
serverseitig) ist ebenfalls unberührt.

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
| 2 | Spatial Hash & Throttling | GUT | Echte SoA-Linked-List, 3-Tier-Throttling, Cell-basierter Sleep/Wake; `SpatialPartitionSystem` ist die Abfrage-Struktur (dormant wegen `profiles: []` im Bootstrap, nicht tot); `SpatialGridSystem` die Overlay-Struktur | `frontier/FrontierCrowdSystem.ts` |
| 3 | Hardware Instancing | TEILWEISE, **Problemursache behoben** | Instancing selbst weiter offen — bei **170 Draw Calls für die gesamte Mob-Bevölkerung** liegt der Gewinn unter der Rauschgrenze. Die Ursache des Würfelproblems war kein fehlendes Instancing, sondern ein **Datenmodell**: `renderData` hatte kein Feld für einen Prefab-Namen. Siehe Nachtrag unten | `FrontierPackPresenter.ts` |
| 4 | Vertex Animation Textures | **vertagt, mit Auslöser** | Null Treffer bleibt. Aber: 170 Mobs gesamt, 1 Mesh pro Mob, und das Frame ist zu 99 % GPU-bound bei 1,1 fps. Die Kopplung an Punkt 3 war eine Fehlannahme über das Ziel | — (vertagt bis ein Prefab existiert) |

---

## Nachtrag — 2026-10-05: Frontier-Mobs sind keine Würfel mehr

Punkt 3 und 4 wurden in einem Zug berührt, und die Begründung hat sich gegenüber der
ursprünglichen Analyse geändert. Was zuerst wie ein Perf-Thema aussah, war ein **Datenmodell-Problem**:

`PackMobArchetype.renderData` hatte genau `{ meshType, color, geometry }` — und `geometry` ist ein
`Record<string, unknown>`, also eine Tüte mit Maßen, kein Verweis. **Es gab kein Feld, in dem ein
Prefab-Name stehen konnte.** Der Renderer hatte deshalb nichts anderes zu greifen als ein
`BoxGeometry`, und der Docblock im Presenter erklärte das korrekt zu einer Designentscheidung, die
es nicht war.

Der Presenter zog nie den `PrefabSystem` — zu Recht, das ist der Entity-Pfad. Die Archetyp-Tabelle
trotzdem nicht zu benutzen war die eigentliche Fehlannahme. Der Vertrag trägt jetzt einen **Namen**,
nicht den Körper:

```
visualPrefab: string | null        // PACK_ARCHETYPES, packages/shared-contracts/src/gameplay/frontier-pack.ts
```

Vier Archetypen, vier verschiedene Gegner, nach **Silhouettenhöhe** gewählt und nicht nach Spezies —
ein Spieler, der einen Stalker nicht von einem Brute unterscheidet, hat von der Darstellung keinen
Nutzen:

| Tier | Prefab | Silhouette |
|---|---|---|
| `pack_common_low` | `enemy_jungle_stalker` | klein, geduckt, vierbeinig |
| `pack_common_mid` | `enemy_hollow_stalker` | aufrecht, Zweibeiner — die Standardform |
| `pack_common_high` | `enemy_tusked_brute` | breitschultrig, Bruiser |
| `pack_elite` | `enemy_oblivion_warden` | massiv, Boss |

Jeder Körper wird auf 1,8 m normalisiert und mit den Füßen auf den Boden gesetzt, damit die
Tier-Ordnung aus der Silhouette kommt und nicht aus dem Zufall der Prefab-Authoring-Höhe.

**Was es nicht gibt:** keine Modelldateien im Repo (null `.glb`/`.gltf`/`.fbx`). Die 23 `enemy_*`-Prefabs
sind prozedurale `compositeMesh`-Körper aus Boxen, Kugeln, Kegeln und Zylindern — die beste
verfügbare Kunst, und sie ist echt. **Und die Mobs bewegen sich nicht:** die Teile tragen
`animation: 'wiggle' | 'float'`, aber die innere Gruppe wird nicht angetrieben. Ein Mob mit steifem
Körper ist ein kleinereres Problem als ein Würfel.

**Drei Fehler, die die Tests erst gefunden haben:**

1. **Die Füße sanken um 7,6 cm.** `present()` überschreibt die Root-Position jeden Frame mit der
   Snapshot-Position, ein Versatz auf der Root ist damit im ersten Frame wieder weg. Er gehört auf die
   innere Gruppe — genau die Eigenschaft, für die sie existiert. Danach nochmal 3,9 cm, weil die
   Root-Skalierung den inneren Versatz mitmultipliziert.
2. **Der Slot-Recycling-Vergleich verglich mit sich selbst.** `existing.archetypeId` wurde überschrieben
   und *danach* verglichen, also immer gleich. Ein rekylklter Slot behielt den Körper des Vorgängers —
   ein Crownspire Elite, der sein Leben lang als Grunt gezeichnet wurde. Zwei Tests fielen um; keiner
   war beim Lesen als falscher Vergleich erkennbar.
3. **Ein Aufruf verschwand unbemerkt.** Beim Entfernen der Per-Frame-Skalierung war
   `applyDamageTint` mitverschwunden, und der „heilt zurück"-Test war grün, weil er volle Gesundheit
   mit voller Gesundheit verglich. Er prüft jetzt zuerst, dass der Mob überhaupt Schaden genommen hat —
   eine Restore-Assertion, die den Schaden nie beobachtet, prüft nichts.

**Und die zweite Population, die du gesehen hast:** `spawnDummy` war nicht gesperrt. Das
Multiplayer-Gate saß nur in `DummyEnemySpawnerEvaluator`, aber `spawnFlyingMask`,
`spawnRandomDummy` und jeder direkte Aufrufer umgehen den Evaluator. Die Sperre sitzt jetzt am
Eingang, weil eine Wache, die man sich an jeder Aufrufstelle merken muss, an einer vergessen wird.
`test/client/gameplay/DummyEnemySpawnGate.test.ts` prüft auch die beiden Fehlrichtungen: dass die
Sperre in Singleplayer nicht hängen bleibt und dass ein System ohne Prädikat weiter spawnt.
| 5 | Floating Origin | GUT | FLOAT64-Origin, Hysterese, Re-Entranz-Guard, Self-Test, `?rebase=0`-Bisektierer | `render/world/RenderOriginShift.ts` |
| 6 | Binäres Netzprotokoll | **Codec gebaut + gemessen 2026-10-10** | Beide Seiten sprechen EIN Format (`packages/shared-contracts`, Uint8Array/DataView), der Client decodiert Binär-Frames und dispatched denselben Message-Shape. Completeness-Guard: unbekannter Entity-Key -> JSON-Fallback der GANZEN Nachricht. **Messung 2026-10-10** (headless, zwei Sockets, aurelia_frontier): mit `SNAPSHOT_ENTITY_DELTA=1` sinkt WORLD_DELTA von 21,3 auf 12,5 KB/s (-41 %, 99,6 % der Frames binär); **ohne** Delta 0 % Binär-Anteil (der Guard fällt auf jedem Full-Record-Frame zurück) - der Schalter lohnt sich nur gemeinsam mit Delta. Default off bis zum Team-Flip | `snapshot/SnapshotBroadcast.ts`, `MultiplayerClient.ts`, `scripts/measure-snapshot-bandwidth.mjs` |
| 7 | AoI Server-Filtering | TEILWEISE | 72-m-Kugel als O(S×E)-Volliteration; Mob-Packs per `_broadcastAll` an alle | `session/SnapshotFilter.ts` |
| 8 | Worker / SAB | FEHLT | Infra vorbildlich, aber `new Worker` existiert nirgends; `Atomics` nirgends | `workers/ChunkSeedWorker.ts` |
| 9 | COOP/COEP | GUT | Dev + Prod (globale MW vor `static`); nur keine `<meta http-equiv>` | `server/src/index.ts:208` |
| 10 | Chunk-Lifecycle & LRU | **GUT** (Asset-Seite geschlossen 2026-10-09) | Terrain-Pipeline vorbildlich; `GltfModelCache.cache`/`reports` jetzt `BoundedCache` mit LRU-Eviction + `disposeEntry` (Cap 32/512), `getGltfModelCacheStats()`; `ResourceManager.soundCache` war nie ein Leak (GC löscht Einträge). Offen: nur noch das globale GPU-Budget übergreifend | `2-systems/gameplay/systems/assets/GltfModelCache.ts` |
| 11 | Vector Flow Fields | **Geschlossen 2026-10-09** | Dijkstra-vom-Ziel-Flow-Field in `PathfindingSystem`, Graduierung nach 2 geteilten Misses, O(1)-`flowDirection`, Invalidierung mit dem Pfad-Cache | `ai/PathfindingSystem.ts` |
| 12 | GPU Loot-Spills | TEILWEISE (Dispose-Seite geschlossen 2026-10-09) | Canvas-Sprite pro Text; kein Atlas, kein Ground-Loot-Label, kein Instancing. **Leak geschlossen:** der Level-Teardown behandelte Sprites falsch — `THREE.Sprite` trägt das modulweit geteilte Quad als `geometry` (wurde mit-entladen) und `material.dispose()` entlässt nicht die `CanvasTexture`-Map (blieb pro P-Toggle-Rebuild in der GPU). Sprite-Zweig in `clearActiveLevelHelper` vor der geometry-Regel: Shared-Geometry übersprungen, Material + Canvas-Map entlassen | `AureliaFrontierWorldBuilder.ts:141`, `ClientWorldRuntimeCoordinatorHelpers.ts` |
| 13 | Prediction & Reconciliation | **GUT** | Vollständig inkl. serverseitiger Lag-Compensation über History-Frames | `server/src/session/combatValidationRuntime.ts` |
| 14 | Boids / Flocking | **Geschlossen 2026-10-10** | Cohesion + Alignment laufen im selben 3×3-Grid-Walk wie die Separation, Wahrnehmungsradius `flockRadiusMeters` (auf eine Zelle gekappt, damit der Walk kein Paar innerhalb des Radius verfehlt), in die **pre-Relaxation-Summe** gefaltet — gleicher Schritt-Clamp, gleiche NaN-Unmöglichkeit. Die Hälften existierten schon: `headingX/Z` wurden in `pushActor` gespeichert und `FRONTIER_CROWD.cohesionWeight/alignmentWeight` standen im Vertrag — aber weder der Solve noch der Producer (`fillCrowdFrame`) nutzten sie. Beide geschlossen: `fillCrowdFrame` füttert `cos/sin(mobWanderHeading[slot])`. Belege: `test/client/engine/gameplay/FrontierCrowdSystem.flocking.test.ts` (7 Tests, mutationsgeprüft) + In-Browser-Suite Check F (F1–F4) | `frontier/FrontierCrowdSystem.ts`, `frontier/FrontierPackSystem.ts` |
| 15 | Deferred Decals | TEILWEISE, **Lücke ist eine fehlende Spielmechanik, keine Engine-Lücke (korrigiert 2026-10-10)** | Die Technik ist generisch — `spawn()` nimmt beliebige `radius`/`lifetime`/`seed` pro Splat, und das Tiefen-Rekonstruktions-Shading ist flächen-unabhängig (es malt, wo die rekonstruierte Weltposition liegt). Was fehlt, ist kein Renderer, sondern ein **Verbraucher**: kein Spielsystem malt heute Bodenzonen (drift_bomb ist Scoreboard/UI ohne Zonen-Mechanik). Eine AoE-Decal-API ohne Aufrufer wäre genau das Unwired-Primitive-Muster, das Punkt 21 in `docs/UNWIRED_PRIMITIVES.md` geparkt hat | `render/BloodSplatField.ts` |
| 16 | Bit-Packed Affixes | **AUDIT-FALSCH** | Affixes gingen nie über die Leitung. Der echte Befund war ein SP/MP-Paritätsloch: die Affix-Mechanik hängt an `DUMMY_ENEMY_KILLED` und lief im MP nie. **Geschlossen** — der Server rollt jetzt Affixes für Elite-Gear. Die Bit-Maske selbst bleibt ungenutzt | `actor/FrontierLootTable.ts:190` |
| 17 | Server Fog of War | **Geschlossen 2026-10-05** | Sichtbarkeits-Gate auf dem Entity-Kanal: Raycast gegen die bereits vorhandene Frontier-Geometrie, plus 1500-ms-Latch gegen das Löschen-Flackern. Default AN, `SERVER_VISIBILITY=0` als Schalter. Mobs fahren auf anderem Kanal und sind nicht Teil davon | `snapshot/ServerVisibility.ts` |
| 18 | Audio Voice-Manager | **GUT** | Nachtrag 2026-10-05: war TEILWEISE, ist gebaut. Voice-Policy-Tabelle mit Budget+Priorität pro Kategorie, Opfer-Auswahl, Telemetrie. `test/gameplay/AudioVoiceBudget.test.ts` | `audio/AudioEngine.ts:120` |
| 19 | FBO Blood-Splatting | TEILWEISE, **Fade ist dokumentierte Designentscheidung (korrigiert 2026-10-10)** | Der Header von `BloodSplatField.ts` begründet es: Persistenz braucht ein Ping-Pong-Akkumulations-FBO und einen Fade-Pass, plus manuelles Clear bei jedem Moduswechsel — Aufwand, den ein 16-Splat-Pool mit 14 s Lebensdauer (7 s Voll, 7 s Fade) im Frontierspiel nicht rechtfertigt. Die Rekonstruktion — die eigentliche Technik des Punktes — existiert und ist exakt; unter logarithmischem Tiefenpuffer wird der Pass ehrlich übersprungen statt falsch zu rechnen | `render/BloodSplatField.ts` |
| 20 | WebRTC P2P | FEHLT | Null Treffer; alles über einen WebSocket | `3-network/network/NetworkTransport.ts` |
| 21 | WebGPU Compute | **TEILWEISE** (2026-10-04 korrigiert, war `FEHLT`) | Im Frame-Pfad weiter WebGL2 und **null** WebGPU-Tokens im Produktivcode. Aber: vier ausgearbeitete Primitives liegen fertig und unbenutzt da — WGSL-Cull, Staging-Ring, Indirect-Draw-Plan, FrustumCuller — als Entscheidung in `docs/UNWIRED_PRIMITIVES.md` mit Tripwire. Der Blocker ist ein WebGPU-Renderer, nicht die Primitive | `2-systems/render/Renderer.ts:12` |
| 22 | Fixed-Point Math | TEILWEISE | PCG32/Mulberry32/Hash gut; Simulation in IEEE-754, kein `Fixed`-Typ | `sdk/deterministic-utils.ts:165` |
| 23 | Hi-Z Occlusion | erledigt, **Restbeleg veraltet** | `DriverOcclusionPass` existiert, in `EngineBootstrapCore.ts:422` verdrahtet, Default aus, per Query-Parameter aktivierbar. Der O(N)-`intersectsSphere`-Loop als *Kostenbeleg* ist überholt: keine Allokation pro Pass mehr (Scratch-Vektor, `CullingSystem.ts:96-99`) und **10 Hz** (`CullingSystem(camera, scene, 0.1)`), nicht pro Frame. Der Zähler, den dieses Audit für den Aufwand benutzt, ist die InstancedMesh-Sektorzahl — nicht die Länge dieser Schleife. | `rendering/CullingSystem.ts:424` |
| 24 | CCD / Swept Bodies | **Geschlossen** (2026-10-09 als schon-geschlossen erkannt) | `resolveMovement` sub-stept mit Delta-Akkumulation (`CCD_MAX_SUB_STEP = 0.35`, promote t aus `VoxelBodyPhysics`); dedizierte Suite `CollisionAuthoritySystem.ccd.test.ts` | `3-network/network/CollisionAuthoritySystem.ts:988` |
| 25 | Delta-Compression | **verdrahtet + gemessen 2026-10-10** | `computeDelta` im Payload-Pfad, unveränderte Entities als `{id, position}` statt weggelassen. **Messung** (headless, zwei Sockets, aurelia_frontier, 340 Mobs): WORLD_DELTA sinkt von 47,7 auf 21,3 KB/s - **-55 %**; mit `SNAPSHOT_BINARY=1` darüber liegt der Kanal bei 12,5 KB/s (-74 %). Default off bis zum Team-Flip | `snapshot/SnapshotBroadcast.ts`, `scripts/measure-snapshot-bandwidth.mjs` |
| 26 | Ring-Event-Bus | **erledigt 2026-10-04** | `EventBus.emit` iteriert indiziert über den Live-Bucket (Re-Entranz-sicher, `test/core/EventBus.test.ts`); `ImpactBus` + `KernelCommandQueue` zero-alloc | `foundation/EventBus.ts` |
| 27 | OffscreenCanvas | **FEHLT, Diagnose korrigiert** | Kein OffscreenCanvas; Worker existiert und wird konstruiert — aber `requestSeed` hat null Aufrufer, weil es keine Seed-Kette gibt. Nicht "ein Aufruf vergessen", sondern die halbe Funktion dahinter fehlt | `workers/ChunkSeedWorkerPool.ts` |
| 28 | PRNG Map-Seeds | **bewusst koordinatengeseelt (Diagnose korrigiert 2026-10-10)** | `hash2` ist seed-los **absichtlich**: `getDeterministicSurfaceHeight` ist dokumentiert PURE — „no randomness that is not seeded by the coordinates themselves … the property the whole extraction was for". Der Server (`CollisionAuthoritySystem`) importiert dieselbe Funktion; ein pro Map gesetzter Modul-Seed würde Modulzustand in jede Höhen-Abfrage bringen, den beide Seiten bei jedem Map-Load identisch setzen müssen, und es gibt genau **eine** Aurelia-Map (`AURELIA_MAP_ID = 'aurelia_frontier'`), deren Terrain sich unterscheiden könnte. „PlaneGeometry-Blob": die Welt ist ein fbm-Höhenfeld — per Definition eine verdrängte Fläche; Chunking/Streaming ist eine Skalenfrage, keine Korrektheitslücke **Build-Profil 2026-10-10:** 70 % des World-Boots ist der Heightfield-Bake ((512+1)2 Vertices, ~1 M Terrain-Auswertungen); `TERRAIN_SEGMENTS` ist der reine Auflösung-Boot-Dial - 512 auf 256 wäre 4x schneller | `spatial/aurelia-terrain.ts:476`, `AureliaFrontierWorldBuilder.ts:96` |
| 29 | IndexedDB VFS | FEHLT | IndexedDB nur als Level-Save; Assets In-Memory-Map; kein KTX2/Draco | `runtime/LevelPersistenceService.ts` |
| 30 | WASM SIMD | TEILWEISE | Rapier3D-compat bringt WASM-SIMD als Fremd-Dep; kein eigener Kernel, kein Rechenweg-Fallback | `physics/RapierPhysicsKernel.ts:68` |

---

## Was die Engine wirklich braucht

### ~~Sofort — Einzeiler, hohe Wirkung~~ · **gestrichen 2026-10-04**

Die Erstfassung empfahl hier `SnapshotBroadcast.ts:170`: `const forceFull = true` → `false`, als
"höchste Wirkung pro Byte in der ganzen Liste". **Diese Empfehlung war falsch** — `computeDelta`
hatte keine Aufrufer, der Wechsel hätte nichts bewirkt.

Was tatsächlich fehlte, war keine Zeile, sondern eine Kodierungsentscheidung:

| # | Was wirklich fehlte | Wo | Stand |
|---|---|---|---|
| 25a | `computeDelta` in den Payload-Pfad einhängen | `SnapshotBroadcast.ts` | erledigt |
| 25b | Festlegen, wie eine **unveränderte** Entity über die Leitung geht | `ReplicationSystem.ts:258` | erledigt: `{ id, position }` |

Die Entscheidung bei 25b fiel zugunsten der kleinstmöglichen Vertragsänderung: die Entity wird
**nicht weggelassen**, sondern als Positions-Delta geschickt. Damit braucht der Client keine
Änderung — `applySnapshot` ist für einen Record ohne `transform.rotation` und ohne
`replicated`-Felder bereits auf No-Op (`ReplicationSystem.ts:221`, `:234`). Die Alternative
(explizite Menge der „betrachteten" Ids, oder `cleanupRemovedEntities` nur bei Full) wäre größer
gewesen und hätte eine zusätzliche Fehlerquelle geschaffen.

**Bis zu einer Zwei-Browser-Messung bleibt `forceFull = true` die korrekte Wahl** — nicht, weil der
Pfad unsicher ist, sondern weil er nie in einem echten Lauf war.

### Erledigt seit diesem Audit (2026-10-04 am HEAD nachgemessen)

Die „letzte Verdrahtung"-Fünf ist zu vier von fünf geschlossen:

| # | Status | Beleg |
|---|---|---|
| 9 | **erledigt** | `<meta http-equiv>` in `client/src/index.html:27-28` |
| 23 | **erledigt** | `DriverOcclusionPass` existiert, in `EngineBootstrapCore.ts:422` verdrahtet, Default aus, per Query-Parameter aktivierbar |
| 26 | **erledigt** | `EventBus` ohne `[...bucket]`-Kopie; Test `test/core/EventBus.test.ts` sichert die Reentrancy ab |
| 27 | **erledigt** | `ChunkSeedWorkerPool` instanziiert `new Worker(...)` (`ChunkSeedWorkerPool.ts:146`), verdrahtet in `EngineBootstrapCore.ts:381`, `?chunks=0` als A/B-Schalter |
| 7 | **implementiert, default off** | `server/src/actor/PerPlayerPackSnapshotRouter.ts`, Env-Schalter `FRONTIER_PACK_AOI=1`, Telemetrie unter `/status` → `frontierPackAoi` |

### Die "letzte Verdrahtung"-Fünf — am 2026-10-04 nachgemessen

Fünf Punkte scheiterten am selben Muster: die Infrastruktur ist fertig, nur der letzte Schritt fehlt.
**Vier davon sind inzwischen geschlossen** (Tabelle oben). Die Liste bleibt als Historie, damit der
Abschluss datiert bleibt:

| # | Was fehlte | Stand 2026-10-04 |
|---|---|---|
| 27 | `new Worker(new URL(...ChunkSeedWorker))` | erledigt |
| 23 | Aufrufer für `EntityRenderer.setOcclusionVisibility` | erledigt |
| 26 | `ImpactBus`-Muster auf den globalen Bus | erledigt |
| 7 | `_broadcastAll` → per-Player-Filter für Mob-Packs | implementiert, default off |
| 9 | `<meta http-equiv>` in `index.html` | erledigt |

### Größte Lücke bei gleicher Investition

**Nur ein Bauteil: Item-Instanzen bitweise packen (Punkt 16).** Der Server macht es für Mob-Packs bereits vor (`FrontierPackSnapshot`) — Bitmask, Dirty-Bit, `generation`-Guard, 3 Dezimalen. Dasselbe Muster auf Items anzuwenden ist mechanisch, kein Forschungsprojekt.

### Der lange Verzug

**Instancing für Charaktere (3+4 zusammen).** Das ist eine Kette: Ohne VAT (GPU-Skinning) kann man keinen instanzierten, animierten Crowd bauen. Aktuell: 100 Mobs × 20 Meshes ≈ 2000 Draw Calls. Der Kommentar in `FrontierPackPresenter` ("The real prefab is a Phase 3 follow-up") ist der eigene Marker dafür.

### Was bewusst *nicht* gebaut werden sollte

Nicht jede Lücke ist eine Lücke:
- **Punkt 21 (WebGPU Compute)** — die CPU-Variante ist nullallokiert und deterministisch. Das wäre eine Neuorientierung mit hohem Risiko für eine Kapazität, die heute nicht angestrebt wird. **Nachgemessen 2026-10-04:** Das gilt unabhängig davon, dass die Primitive inzwischen fertig dastehen — sie zu nutzen setzt einen WebGPU-Renderer voraus, und der ist die eigentliche Neuorientierung.
- **Punkt 23 (Hi-Z)** — bei 15 440 Instanzen in 9 Sectors ist ein O(N)-Frustum-Pass vertretbar.
- **Punkt 6 (Binärprotokoll)** — macht erst nach Punkt 25 Sinn, und Punkt 25 ist inzwischen selbst ein Vertragsproblem (25a/25b). Vorher komprimiert man Full-Snapshots binär, also den falschen Engpass.

---

## Methodische Anmerkung

Dieses Audit ist **statisch**: Datei-Inventar und Verdrahtungsprüfung, keine Laufzeitmessung. Zwei Konsequenzen:

1. Die Status-Werte sind **Verdrahtungs**-Werte, keine Performance-Werte. "GUT" bei Punkt 5 heißt "die Precision ist sauber gelöst", nicht "die Framerate ist gut".
2. Aussagen der Form *"läuft"* stammen aus Importketten und Aufrufern, nicht aus einem Lauf. Wo nur eine Datei existiert und kein Aufrufer gefunden wurde, steht das explizit dabei (Punkte 8, 23, 27).

Der zweite Punkt ist der wichtigste Befund dieses Audits: **Bei fünf Punkten (7, 14, 20, 23, 27) ist die Aussage "fehlt" eigentlich "gebaut und nicht angeschlossen."**

> **2026-10-04, nach der Re-Audit-Runde:** derselbe Befund trifft inzwischen auch **Punkt 21** zu
> (vier fertige GPU-Primitive, per Manifest und Tripwire bewusst unbenutzt) sowie **Punkt 25**, wo
> `computeDelta` ohne Aufrufer dasteht. Die Liste ist damit eine Liste von *fast* geschlossenen
> Verdrahtungen, nicht von fehlender Arbeit — und jeder einzelne Fall ist billiger zu schließen als
> neu zu bauen, weil die schwere Hälfte bereits steht.
