# HANDOVER — Game-Feel-Session (2026-10-02 → 2026-10-03)

Zum Weiterleiten in eine neue Session. Lese zuerst den Abschnitt **STAND**, dann
**OFFENE PUNKTE**. Alles hier ist verifiziert kompiliert (`npx tsc --noEmit -p
client/tsconfig.json` = 0 Fehler, Stand 2026-10-03 10:40) und durch 84 Unit-Tests
abgedeckt (3 Testdateien, alle grün). **Nichts davon ist im Spiel gesehen worden
außer den unten unter OFFEN genannten Punkten.**

---

## 0. WICHTIGSTE RAHMENBEDINGUNG

**Das `bash`-Tool des Agenten war in dieser Session die gesamte Zeit über tot.**
Es führt nichts aus: kein Output, keine Side-Effects, nicht mal `echo`. Ein
Schreibversuch via `Out-File` hat keine Datei angelegt. `Grep`/`Glob`/`ripgrep`
schlagen mit Exit-Code 5 fehl.

Konsequenz für die neue Session:

- **Es gab keinen einzigen Compiler-Lauf, während der Großteil entstanden ist.**
  Verifiziert wurde ausschließlich durch Read-Back von Hand plus Tests, die der
  Nutzer selbst laufen lassen musste.
- Für Exploration **Subagenten vom Typ `explore` benutzen** — deren
  Directory-Read und Read mit Offsets funktionieren. Zwei davon lieferten
  hervorragende, präzise Berichte und sind der einzige Weg, um in dieser Umgebung
  Code zu finden.
- Der Nutzer hat `tsc` und `vitest` selbst ausgeführt und die Ergebnisse
  gepostet. Diese Zusammenarbeit ist die einzige Verifikationsquelle, die es gab.

---

## 1. STAND: was gebaut wurde

Neun Systeme aus einer Spezifikation, alle **verdrahtet**, nicht nur angelegt.
Jedes mit einem dokumentierten Grund, warum es so und nicht anders gebaut ist —
die Kommentare in den Dateien sind der eigentliche Lieferumfang, nicht die
Zeilen.

### #14 — Parabolische Loot-Spill-Kinematik
`client/src/2-systems/gameplay/systems/frontier/FrontierGroundDropSystem.ts`

- `GroundDrop` hatte weder `y` noch `vx/vy/vz`; `place()` spawnte einmal, der
  Item-Tick war für immer tot. Jetzt semi-implizites Euler direkt im Datensatz.
- Restitution e = 0.35, horizontale Reibung 0.6, **Freeze nach exakt 2 Bounces**
  (`settled` → ein Boolean-Test, danach Null Kosten).
- Semi-implizit **speziell**, weil explizites Euler die Höhe des ersten Aufpralls
  von der Frame-Position abhängig machen würde.
- Drei Fallen, die bewusst behandelt sind: der Lichtstrahl spawnt erst beim
  Aufsetzen (nicht in der Luft), Auto-Collect und Truhen-Zugriff prüfen `settled`,
  und ohne `updateTransform`-Port wird **gar nicht erst gespillt**.
- Neuer optionaler Port `terrainHeightAt`, verdrahtet in
  `AureliaFrontierRuntimeDirector.ts` (spät aufgelöst, `NaN` = „keine Antwort").

### #15 — Dual Cursor, zwei Hälften
- **15a Hardware-Pfeil:** `client/src/2-systems/render/GameCursor.ts` — CSS-Cursor
  als **SVG-Data-URI**, Hotspot zentriert, mit `auto`-Fallback. Percent-encodet
  (`%3C`/`%23`), weil ein roher `<` in einem `url()` auf strengeren Parsern
  **still** keinen Cursor erzeugt. Verdrahtet in `PlayController.setGameplayCursorHidden`.
- **15b Boden-Decal:** `client/src/2-systems/render/GroundCursorDecal.ts` —
  analytischer Marsch gegen `TerrainHeightProvider.getHeightAt`, **kein
  Physics-Raycast** (ein Wallcast würde den Ring an die Wandbasis schicken).
  Unter Pointer-Lock ist der Aim der Screen-Center, sonst der Pointer.

**Fadenkreuz — wichtig, siehe OFFEN #1.** `PlayController` hatte **kein**
DOM-Fadenkreuz, und unter Pointer-Lock unterdrückt der Browser den OS-Cursor.
Es wurde deshalb nachgetragen: `ensureCrosshair()`/`setReticleVisible()` in
`PlayController`, sichtbar **nur** bei Lock. Unlocked übernimmt der CSS-Cursor.
Beide sind exklusiv, nie gleichzeitig.

### #16 — Dismemberment
`client/src/2-systems/render/Dismemberment.ts`

- Die GPU-Vertex-Bitmaske aus der Spec ist hier **nicht verfügbar**: es gibt keine
  Skinned Meshes, Mobs sind prozedurale Composites. Umgesetzt über die Struktur,
  die die Kunst hat: `userData[DISMEMBER_HEAD_TAG]` an Schädel/Kiefer/Braue,
  Mesh ausblenden, identisches Mesh aus einem Pool in die Welt.
- **Der Pool besitzt sein eigenes Material.** Das ist der eigentliche Grund: das
  `headMaterial` eines Mobs ist `perEntityMaterial` und stirbt mit ihm. Ein
  abgetrennter Kopf, der es hält, rendert mit einem **disposed** Material — was
  wie ein Shading-Bug aussieht und nicht wie ein Lifetime-Bug.

### #17 — Blood Splats
`client/src/2-systems/render/BloodSplatField.ts` + Composite-Shader in
`PS1RenderingPipeline.ts`

- Als **Tiefen-Rekonstruktion im bestehenden Composite**, nicht als Decal-FBO:
  `uInverseViewProjection * vec4(uv*2-1, depth*2-1, 1)`, geteilt durch `w`.
  Ein neuer `DepthTexture` (24 bit) am aufgelösten Render-Target.
- Rekonstruktion **vor** dem Dithering, damit die PS1-Bänderung nicht mitschwimmt.
- Unter **Log-Depth abgeschaltet** (`uDepthReconstructionAvailable`), statt eine
  Rekonstruktion zu fahren, die auf genau den High-End-Maschinen falsch ist, die
  diese Policy gewählt haben.
- Splats **verblassen**; echte Persistenz bräuchte ein Accumulation-FBO.

### #18 — Screen-Space-Shockwaves
`client/src/2-systems/render/ShockwaveRegistry.ts` + Shader

- Kein neuer Post-Pass: der Composite existiert schon, Distortion **vor**
  `texture2D`, weil nachher das Dithering mitschwimmt.
- Radius-Projektion aus `projectionMatrix.elements[5]`, exakt die Silhouette
  einer Kugel. Aspect aus `m[5]/m[0]`, weil `THREE.Camera` kein `.aspect` hat.
- Getriggert in `WeaponSystem.applyProjectileImpact` bei `splashRadius > 0`.

### #19 — Lean-Banking (zwei Teile)
- **Mobs:** `client/src/2-systems/gameplay/systems/feel/LeanBank.ts`, kritisch
  gedämpfte Feder (`feel/SpringDamper`, `CRITICAL`). Kompositionsreihenfolge
  **Yaw → Roll → Terrain**: ein Körper lehnt sich relativ zur eigenen Up-Achse.
- **Kamera:** `ClientWorldRuntimeCoordinatorCameraSync.ts`. Der Spieler hat im
  Frontier **keinen sichtbaren Body** (`localAvatarVisible = false`, First-Person),
  also sitzt der Bank auf der Kamera. **Ein Roll bewegt die Vorwärtsachse nicht** —
  das Fadenkreuz löst also auf denselben Weltpunkt auf. Erlaubt nach
  `feel/INTEGRATION.md` §3 („a spring may smooth anything that only affects the
  CAMERA"). Fly-Mode ausgenommen, weil `updateFlyMode` seine Strafe-Basis aus
  `camera.getWorldDirection()` bildet.

### #20 — Poise-Break
`client/src/1-kernel/core/kernel/PoiseStorage.ts` (Zwillingsbruder von
`HitstopStorage`), verdrahtet in `SimulationKernel` (`swapDense`, `setActiveCount`)
und `FeelCoordinator`.

- **32 Bit gepackt pro Entity** (current/max/regen-timer/flinch-tier), weil ein
  Horde-Walk über einen Cache-Stream läuft, nicht über drei.
- `POISE_COST_PER_KIND = [0, 12, 34, 0]`. Light kostet **absichtlich nichts** —
  sonst ist die Hierarchie wieder „bei jedem Klick zucken".
- `PoiseTaxonomy.ts`: poot 24 / husk 100 / caster 140 / brute 220 /
  **flyingMask 0 = unbreakbar**.
- Per-Entity-Bruch-Stufe in `breakTierBuffer`, getrennt vom gepackten Wort: das
  eine ist Ereignis (wird einmal konsumiert), das andere ist Mob-Eigenschaft.

### #21 — Bullet-Time-Stall
`client/src/2-systems/graphics/BulletTimeClock.ts`

- **Zweite Uhr, rein visuell.** `GameLoop.setEngineTimeScale` ist der falsche
  Hebel: er verlangsamt die Simulation selbst und ist mit der Admin-Pause geteilt.
- Rampe läuft mit **unskaliertem** Delta (sonst dehnt sich der Stall, wenn das
  Spiel schon langsam ist).
- Angewendet in `InterpolationSystem.resolveVisualAlpha`; der Tick-Rücksprung auf
  0 wird als „neuer Tick, Position halten" behandelt, sonst ruckt die Alpha
  60×/s zurück.
- Trigger in `FeelCoordinator.handleImpact` bei `isCrit && isKill`, mit Cooldown
  gegen Dauer-Slowmo bei Crit-Spam.

### #22 — Terrain-Alignment
`client/src/2-systems/graphics/TerrainAlignment.ts`

- **Zentraldifferenz statt der Drei-Punkt-Form aus der Spec.** Auf einem
  Heightfield liegen linker Fuß, rechter Fuß und Wurzel in einer Ebene; das
  Kreuzprodukt hat **exakt null Y-Antwort** und liefert die Ebenennormale.
- Maximal 35°, auf die **Normale** geklemmt (nicht auf die Winkel) — sonst zeigt
  die Up-Achse nachher nicht mehr auf den Boden, um den geklemmt wurde.
- Verdrahtet in `DummyEnemyVisualSync` + `DummyEnemySystem.setCollisionAuthoritySystem`.

### Beine und Augen (spätere Iteration)
- `EntityRenderer.createDummyPrefabObject`: **Hüft-Pivots** für die Beine
  (`buildLeg`, spiegelt `buildArm`, Pivot auf Hüfthöhe, Mesh darunter,
  `root.userData.leftLegPivot`). Ohne Pivot schwenkten die Beine um die Mitte des
  eigenen Schienbeins.
- `DummyEnemyVisualSync.poseLegs`: Walk-Cycle, **skaliert mit echter
  Geschwindigkeit** (finite Differenz der autoritativen Position), Antiphase
  (gleiche Phase = Hüpfen), 4,4 Hz / 0,34 rad — unter dem Spieler, weil das
  Zombies sind und weil Kastenbeine an einem Kastenrumpf bei 0,7 rad durch die
  Taille schneiden.
- `pulseEyes`: **Farb**-Puls, kein Emissive — `MeshBasicMaterial` hat keinen
  Emissive-Kanal, weshalb `applyHitFeedback` die Augen überspringt und ein Treffer
  das Gesicht weiß um zwei feste Punkte herum aufblitzen lässt.
- Die Augen haben ein **eigenes Material**, weil `eyeMaterial` an vier Meshes
  geteilt war (beide Augen + Rot-Maske + Schamanen-Orb) und ein Puls darauf den
  Stab des Schamanen mitblinken lassen hätte.

---

## 2. Tests

```
npx vitest run --config test/vitest.config.ts test/GameFeelSystems.test.ts test/FrontierLootSpill.test.ts test/RenderGameFeel.test.ts
```

84 Assertions, alle grün. Drei Dateien, weil eine Fehlschlag-Kaskade in einem
Bundle nicht auffällt, was in einem anderen falsch ist.

Die Tests haben **zwei echte Bugs gefunden**, die ohne sie durchgegangen wären:
`poiseProfiles()` war ein flacher Copy (ein Aufrufer konnte die Live-Tabelle
umschreiben) und `GameCursor` behauptete in seinem Kommentar eine
Percent-Encoding, das es nicht tat.

**Die GLSL-Blöcke sind von keinem Test erreicht.** Weder Shockwave-Refraction,
noch Depth-Reconstruction, noch der Decal-Marsch.

---

## 3. OFFENE PUNKTE — in dieser Reihenfolge abarbeiten

### #1 Fadenkreuz (unverifiziert)
Der Nutzer meldete am 2026-10-03 10:40: **„weitestgehend fehlt jetzt irgendwie
das fadenkreuz"**, getestet im Zombie-Horde-Modus.

Der Code ist gebaut: `PlayController.ensureCrosshair()` +
`setReticleVisible(hidden)`, aufgerufen aus `setGameplayCursorHidden`. Aufrufbar
wird es nur über `setGameplayCursorHidden(true)`, also nur bei Pointer-Lock.

Zu prüfen und zu klären:
1. Kommt `setGameplayCursorHidden(true)` im Zombie-Horde-Modus überhaupt an?
   Pointer-Lock-Request **ohne User-Geste** wird vom Browser abgelehnt; die
   Session spielt dann dauerhaft unlocked, und dort übernimmt der CSS-Cursor.
   Der Nutzer könnte also schlicht den **CSS-Cursor** sehen wollen — der über
   `getCursorTarget()` am Canvas hängt und bei `null` stillschweigend
   verschwindet.
2. `getCursorTarget()` liefert null, wenn das Canvas nicht gefunden wird. Dann
   gibt es weder Pointer noch Fadenkreuz.
3. In der HUD-Schicht prüfen, ob es bereits ein Reticle gibt, das nur unter
   bestimmten Bedingungen rendert.

**Recherche, die für eine neue Session fehlt:** wo das Fadenkreuz in den anderen
Modes (Frontier, RTS) gezeichnet wird, und ob `HitFeedback` ein eigenes
Crosshair besitzt (im Überblick wurde eines erwähnt, der Pfad wurde aber nicht
verifiziert).

### #2 Beine animieren nicht (unverifiziert)
Der Nutzer meldete: **„die zombies floaten immer noch auf mich zu"**.

Die Vermutung ist belegt und prüfbar: `dummy.legL`/`legR` werden in
`DummyEnemySystem.createVisualEntity` (~Zeile 4742) aus
`mesh.userData.leftLegPivot` gelesen. **Wenn der Zombie-Horde-Mob nicht über
`createDummyPrefabObject` erzeugt wird**, gibt es diese Pivots nicht und
`poseLegs` kehrt sofort zurück (`if (!dummy.legL && !dummy.legR) return;`).

Zu prüfen:
1. Welchen `meshType` bekommen Zombie-Horde-Mobs? Ein `composite` oder ein
   autorisiertes `.glb` hätte keine Leg-Pivots, und `createDummyPrefabObject`
   liefert sie nur für `dummyPrefab`.
2. Falls ja: Der Fix ist, die Pivot-Auflösung nicht am Spawn zu binden, sondern im
   Visual-Sync aus dem tatsächlichen Mesh zu adoptieren — so wie
   `adoptArmPivots` es für die Arme tut und dort ausdrücklich als Fallback
   existiert. **Die Beine haben diesen Fallback noch nicht.**
3. `planarSpeed`: prüfen, ob `leanDt` in `sync()` wirklich > 0 ist (er ist 0 im
   allerersten Frame und bei `performance.now() === 0`).

### #3 Dismemberment macht nicht das Gewünschte (Richtungsänderung!)
Der Nutzer meldete: **„wenn ich einen abschieße, dann verschwindet er und an
seinem kopf ist dann halt ein andersfarbiger kopf. eigentlich sollte der kopf doch
wegsein?"** und **„und der mob so ragdoll mäßig hinfliegen, wär das nicht cool?"**

Analyse: Der Körper skaliert in `DummyEnemySystem.updateDeathFeedback` in 0,42 s
auf Null. Was übrig bleibt, ist **ein einzelner grauer Kopf auf dem Boden**, weil
das Feature genau das gebaut hat: „Kopf löst sich und fliegt". Der Nutzer wollte
das nicht — er will, dass **der ganze Körper wegfällt**.

Das ist kein Bug, das ist eine Feature-Umkehr. Die offene Frage ist, was
gewünscht ist:

- **Variante A — Ragdoll:** der komplette Mesh-Root bekommt beim Tod einen
  Impuls plus eine Winkelgeschwindigkeit und fliegt weg, statt zu skaliieren.
  `updateDeathFeedback` ist die Nahtstelle. Erforderlich: Aufräumen (Rückgabe nach
  der Flugzeit), Kollisionsfreigabe, und der Mesh darf nicht mehr am
  Entity-Transform hängen, weil der weiter jeden Frame geschrieben wird.
- **Variante B — gar kein Detachable:** der Kopf wird nur ausgeblendet und der
  Körper fällt als Ganzes weg. Der Pool und die Physik fliegen raus.

**Nicht selbst entscheiden** — das ist eine Design-Frage, und die Antwort ändert,
ob `Dismemberment.ts` bleibt oder fällt.

Zusätzlich ungeklärt: die **Farbabweichung** (grauer Pool-Kopf auf rotbraunem
Körper). Wenn Variante B oder A gewählt wird, ist sie moot.

### #4 `setSuperArmor` wird nie aufgerufen
Der Modus existiert in `PoiseStorage`, hat aber keinen Aufrufer. Super Armor
(„Boss kann nicht unterbrochen werden") braucht einen Windup-Pfad, der nicht
gefunden wurde. **Nicht raten** — Bossen eine Immunität zu geben, die niemand
verifiziert hat, ist schlechter als der fehlende Haken.

### #5 Der Spieler-Body hat kein Lean — er ist unsichtbar
Gelöst für die Kamera, aber falls es je einen Third-Person-Modus für den Spieler
gibt: `PlayerModelSystem.syncLocalAvatarTransform()` (Zeile ~1019) schreibt
`localAvatarGroup.rotation.set(0, yaw, 0)` und würde einen Roll löschen.
`AvatarBuilder.createAvatarGroup()` hat keine `leanGroup`-Ebene, im Gegensatz zum
Mob-Prefab (`EntityRenderer.ts:1230`).

### #6 MP-Mobs haben keine Decapitation
`FrontierPackPresenter` nutzt komplett andere Meshes und läuft nicht durch
`DummyEnemySystem.updateDeathFeedback`.

---

## 4. Fallstricke, die Zeit gekostet haben

1. **Keine Backticks in GLSL-Kommentaren.** Der Fragment-Shader ist ein
   Template-Literal; ein Backtick in einem Kommentar beendet den String und
   erzeugt `TS1005` an scheinbar völlig unabhängigen Zeilen.
2. **`noUnusedLocals` ist in `client/tsconfig.json` NICHT gesetzt** (nur in
   `tsconfig.world.json`). Unbenutzte Imports und private Felder sind dort kein
   Fehler — aber `strict: true` schon.
3. **`tsc` überspringt die Control-Flow-Analyse einer Datei, die einen anderen
   Fehler hat.** Ein latenter Fehler in `EntityRenderer` (ein `let geometry`, das
   in einem `switch` nur in manchen Zweigen zugewiesen wird) wurde erst sichtbar,
   nachdem der Typ-Fehler in Zeile 358 behoben war. **Nach jedem Fix die ganze
   Datei neu prüfen, nicht nur die gemeldete Zeile.**
4. **Ein Feld und ein Getter können in TypeScript nicht denselben Namen haben.**
   Bei `HitFlash.firedCount`, `InputBuffer.droppedCount`,
   `FlythroughCameraSystem.stage` war das der Fehler. Konvention der Wahl hier war:
   das **private** Feld umbenennen, der **Getter** bleibt, weil er die öffentliche
   Fläche ist. Und: bei `stage` dann die **beiden Schreiber** mitziehen — das wurde
   beim ersten Mal vergessen und kam als TS2540 zurück.
5. **`THREE.Camera` hat kein `.aspect`.** Steht nur auf den konkreten
   Projektionsklassen. Aus der Projektionsmatrix lesen: `m[5]/m[0]`.
6. **Typen für `onBeforeCompile` nicht benennen.** Die installierten
   `@types/three` kennen `WebGLProgramParametersWithUniforms` nicht. Statt einen
   Typ zu schreiben, den der Compiler nicht hat, die Signatur ableiten:
   `Parameters<NonNullable<THREE.Material['onBeforeCompile']>>[0]`.
7. **`Object.entries` statt `Object.keys`**, wenn der Map-Wert ein Objekt ist.

---

## 5. Wenn du hier weitermachst

Reihenfolge, die ich empfehlen würde:

1. **#2 Beine** — das ist die einzige Stelle, an der etwas gebaut ist und
   nachweislich **nichts passiert**. Erst die Frage beantworten, welchen
   `meshType` Zombie-Horde-Mobs bekommen; der Fix ist dann klein (Leg-Pivot-
   Adoption im Visual-Sync, analog `adoptArmPivots`).
2. **#1 Fadenkreuz** — herausfinden, welche der drei Zustände (Pointer-Lock aktiv /
   Lock abgelehnt / kein Canvas gefunden) im Spiel tatsächlich gilt.
3. **#3 Ragdoll** — dem Nutzer die Frage stellen, dann umsetzen.
4. Alles andere liegt jenseits des Tages.

Was **nicht** erneut gemacht werden muss: die Suche nach der Nahtstelle des
Spieler-Avatars. Die ist gefunden und dokumentiert (Abschnitt #19).