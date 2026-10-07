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