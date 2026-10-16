# AURELIA MULTIPLAYER — Sprint-Marathon-Plan

**Sprint-Ziel:** Zwei verbundene Spieler stehen in derselben Aurelia Frontier, sehen
dieselben Mobs, kämpfen gemeinsam gegen sie und beobachten die Manipulationen des
anderen live. Kein darüber hinaus.

**Stand Phasen −1 bis 4:** implementiert (2026-09-29). Phase 5 (Physik-Simulation) bewusst nicht Teil des Sprints.
**Grundlage:** `docs/AURELIA_MULTIPLAYER_ARCHITECTURE.md` (v0.3.1) — die
Korrekturen aus Abschnitt 2 dieses Dokuments sind eingearbeitet.
**Verifikationsstand:** alle Module kompilieren (`get_errors` sauber über
`server/src`, `client/src`, `test`). **Kein einziger Test wurde ausgeführt** —
das Terminal ist nicht verfügbar. Siehe Abschnitt 5.

---

## 0. Wie dieses Dokument zu lesen ist

| Marker | Bedeutung |
|---|---|
| **[V]** | **Verifiziert** — im Code gelesen und/oder durch Tests abgedeckt |
| **[U]** | **Unverifiziert** — vor Umsetzung messen, nicht annehmen |
| **[A]** | **Annahme** — aus dem Plan übernommen, nicht geprüft |

Zusätzlich zum Code-Marker oben verwendet die Roadmap `✅` / `⬜` für den
Sprint-Status. Ein ⬜ mit einer Zahl in Klammern ist eine **Schätzung in
Tagearbeit** und keine Zusage.

---

## 1. Wo wir stehen

### 1.1 Was Phase 1 geliefert hat

Der Kern des Problems war ein fehlendes Konzept, kein fehlender Code: **auf dem
Server wusste niemand, wer ein Welt-Objekt hält.** Vorher war
`server/src/core/GameSession.ts` nur `Map<string, WorldObjectState>` — eine
Beschreibung davon, *wo* eine Kiste ist, ohne jede Information darüber, *wer sie
trägt*. Die Eigentümerschaft wurde komplett im Client entschieden, in
`WorldObjectAuthorityService.getOwnedAuthorityId()`.

Daraus folgte genau der gemeldete Fehler: Spieler B schob eine von A platzierte
Kiste, B sendete *gar nichts* an den Server (kein Besitzer ⇒ kein Sendepfad), die
Kiste bewegte sich nur lokal bei B und sprang bei A auf ihre alte Position
zurück. Kein Debugging hätte das gefunden — es war eine Eigenschaft des
Modells, die man entscheiden musste.

**Die tragende Regel, die jetzt gilt:**

> Ein Welt-Objekt hat genau einen Schreiber. Entweder den Server (Halter aktiv)
> oder den platzierenden Client (niemand hält es). Nie beide.

### 1.2 Neue Dateien

| Datei | Phase | Zweck |
|---|---|---|
| `server/src/world/WorldObjectStore.ts` | 1 | Zustand **+ Besitz**. Enthält *alle* Regeln: Reichweite, Geschwindigkeitsbudget, Geometrieprüfung, Disconnect-Freigabe. **[V]** |
| `server/src/gameplay/WorldObjectCommands.ts` | 1 | Drei Kommandos. Nur Transport und Verdrahtung, keine Regeln. **[V]** |
| `server/src/world/WorldObjectMapView.ts` | 1 | Facade über den Store, damit die ~20 bestehenden Zugriffsstellen unverändert weiterlaufen. **[V]** |
| `client/src/4-runtime/diagnostics/debug/MultiplayerDiagnosticProbe.ts` | 0 | `__mpProbe()` — beantwortet die sechs Diagnosefragen live im Browser. **[V]** |
| `server/src/actor/FrontierServerMob.ts` | 2 | Der **eine** serverautoritative Mob. Wander/Chase, sonst nichts. **[V]** |
| `server/src/actor/FrontierPackRuntime.ts` | 3 | Der Port. Pack-Zonen, SoA, Aggro, Separation, Melee. **[V]** |
| `server/src/actor/FrontierLootTable.ts` | 4 | Serverseitige Drop-Tabellen, gewichtet, deterministisch. **[V]** |
| `server/src/actor/FrontierPackSnapshot.ts` | 3 | Wire-Format, 20-Hz-Kadenz, HP-Delta-Gating, Client-Interpolator. **[V]** |
| `server/src/gameplay/ItemPickupCommands.ts` | 4 | `item_pickup_intent` — Reichweite, Cooldown, Credit. **[V]** |
| `server/src/gameplay/FrontierSmithRoll.ts` | 4 | Serverseitiger +1..+12-Wurf. **[V]** |
| `test/server/WorldObjectStore.test.ts` | 1 | 14 Tests: Ownership, Clamping, Reichweite, Disconnect. **[V]** |
| `test/server/WorldObjectCommands.test.ts` | 1 | 7 Tests: Replikation, Ablehnung, Toten-Regel. **[V]** |
| `test/server/FrontierPackRuntime.test.ts` | 3 | 15 Tests: Population, Aggro, Loot, Separation, Determinismus. **[V]** |
| `test/server/FrontierPackSnapshot.test.ts` | 3 | 13 Tests: Kadenz, Delta, Interpolation, Winkel. **[V]** |
| `test/server/FrontierSmithRoll.test.ts` | 4 | 20 Tests inkl. **Drift-Test** gegen die Client-Tabelle. **[V]** |
| `test/server/ItemPickupCommands.test.ts` | 4 | 11 Tests: Cooldown, Reichweite, Credit-Fehlerfall. **[V]** |

### 1.3 Geänderte Dateien

**Server**
- `server/src/core/GameSession.ts` — Store eingehängt, Legacy-Kanäle gaten,
  Disconnect-Freigabe, **Actor-Tick überhaupt erst angeschlossen** (er war tot),
  Pack-Runtime, Pack-Snapshot, Pickup-Intent, Schmied-Tabelle, Diagnostik.
- `server/src/session/tickRuntime.ts` — `updateActorRuntimeForPopulations` für
  mehrere Profile; der Singleton-Pfad ist jetzt ein Aufrufer davon.
- `server/src/actor/AuthoritativeActorRuntime.ts` — `ensureInstance`,
  `ensureInstanceCount`, `trimProfile`, `destroyProfile`, Instanz-Budget.
- `server/src/sessionContracts.ts` — `placedByPlayerId` für den Lobby-Kanal.
- `server/src/index.ts` — Lobby-Relay: Besitz wird beim Platzieren notiert und
  beim Update geprüft.

**Client**
- `client/src/3-network/network/MultiplayerContracts.ts` — `holderPlayerId`,
  `velocity`, drei Intent-Sender, `world_object_holder_changed`, Pack-Snapshot-
  und Pickup-Typen.
- `client/src/3-network/network/MultiplayerClient.ts` — Intent-Sender,
  `sendItemPickupIntent`, `frontier_pack_snapshot`, Pickup-Ergebnisse.
- `client/src/2-systems/gameplay/game/WorldObjectAuthorityService.ts` — Holder-
  Tracking, Intent-Methoden, **Writer-Regel in `syncOwnedEntity`**.
- `client/src/2-systems/gameplay/systems/interaction/PhysGunSystem.ts` — Greifen
  und Droppen als Intent.
- `client/src/2-systems/gameplay/systems/inventory/InventoryGridManager.ts` —
  `hasServerInventorySource()`.
- `client/src/4-runtime/runtime/GameLaunchCoordinator.ts` — **Phase −1**: kein
  Disconnect mehr, `resolveLaunchPlayerId`, `initializeInventoryForLaunch`.
- `client/src/4-runtime/runtime/bootstrap/createGameLaunchCoordinator.ts` — neue
  Ports verdrahtet.
- `client/src/4-runtime/runtime/bootstrapClientRuntime.ts` — Probe installiert,
  Inventar-Manager übergeben.
- `client/src/4-runtime/runtime/bootstrap/wireRuntimeAssemblies.ts` — Verdrahtung.

---

## 2. Entscheidungen, die den Rest des Sprints prägen

### 2.1 Clampen schlägt Ablehnen (bei Tempo-Überschreitung)

Die naheliegende Implementierung lehnt ein zu schnelles Move-Intent ab. Das ist
schlechter, als es aussieht: der Client hat das Objekt bereits lokal bewegt, ein
Reject lässt die Seiten bis zum nächsten vollen Snapshot auseinanderlaufen — der
Spieler sieht die Kiste **zurückspringen**. Clampen akzeptiert die Richtung und
kürzt die Länge, Server und Client bleiben innerhalb eines Frames auseinander
und ein Teleportversuch scheitert trotzdem. **[V]**

Für eine **ungültige Zielposition** gilt das nicht — „in einer Wand" hat keine
Teilversion, das wird abgelehnt und der Halter behält den Griff. **[V]**

### 2.2 Reichweiten: Client 34 m, Server 8 m

Die Physgun-Reichweite im Client (`GRAB_REACH_METERS = 34`) ist bewusst weit. Der
Server ist mit 8 m beim Greifen und 12 m beim Halten deutlich enger. Das ist kein
Widerspruch, sondern die Lücke, in der sonst geschummelt wird: der Client darf
etwas weit weg *sehen*, der Server nicht *nehmen*. **[V]**

### 2.3 Ownership überlebt die Übergabe Lobby → Session

Der Lobby-Relay ist ein **dritter** World-Object-Kanal (die Recherche-Doku nennt
zwei). Er war völlig unvalidiert: beliebiges `Math.random()`-ID, kein Besitz. Jetzt
wird `placedByPlayerId` beim Platzieren notiert und beim Update geprüft, und
`seedWorldObjects` trägt den Besitzer in die Session. Sonst verliert ein Spieler
mit dem Rundenstart das Recht, seine eigene Prop zu bewegen. **[V]**

### 2.4 Der Client behält die lokale Vorhersage

Bei aktivem Halter-Lock **sendet** der Client ein Intent, statt zu schreiben — aber
er bewegt das Objekt lokal weiter. Der Physgun hat es in diesem Frame bereits
bewegt, und das soll sich sofort anfühlen. Die Server-Antwort korrigiert, wenn
geklemmt oder abgelehnt wurde. **[V]**

### 2.5 Was Phase 1 ausdrücklich NICHT liefert

Momentum, Werfen mit Geschwindigkeit, Stapeln, Liegen, Reibung. Ein Validator sagt
„diese Position ist erlaubt", nicht „so fühlt sich das an". Das ist ein Simulator
und ein eigenes Vorhaben — siehe Roadmap Phase 5, **nicht Teil dieses Sprints**.

---

## 3. Roadmap

Die Reihenfolge weicht bewusst vom ursprünglichen Plan ab. **Phase −1 existiert
im alten Plan nicht und ist trotzdem die wichtigste Phase des Sprints** — ohne sie
ist keine der anderen ausführbar.

### Phase −1 — MP-Erhalt im Aurelia-Launch ✅ (fertig)

**Der Blocker, den der alte Plan nicht kannte.** `runAureliaFrontierLaunch` rief
`disconnectMultiplayerSession()`, sobald eine Session verbunden war, und
`finishAureliaFrontierLaunch` benutzte danach hart `getLocalFreeplayPlayerId()`.
Aurelia war auf Launch-Ebene fest verdrahtet offline. **[V]**

**Umgesetzt:**
1. Der Disconnect ist entfernt. Die anderen Launch-Pfade (freeplay, horde,
   scripted, drift_bomb, RTS) trennen weiterhin — das ist dort richtig, denn
   diese Modi sind single-player.
2. `resolveLaunchPlayerId()` statt der Konstanten. Bewusst erst am
   Verwendungsort aufgelöst, nicht am Launch-Beginn: ein kalter Frontier-Build
   dauert Sekunden, und ein Socket kann in diesem Fenster fallen.
3. `initializeInventoryForLaunch()` trennt Offline-Grid von Server-Inventar. Die
   Regel steht einmal da: **Offline-Seeding nur, wenn es keine Serverquelle
   gibt.** Der `hasServerInventorySource()`-Test prüft `!offlineMode`, nicht
   `inventory !== null` — ein Grid existiert in beiden Modi.

**Abnahme:** ⬜ Noch nicht verifiziert. Erfordert zwei verbundene Clients.

---

### Phase 0 — Diagnose ✅ (Instrument gebaut, Fragen offen)

Das Instrument steht: `__mpProbe()` in der Browser-Konsole, plus ein
`mp_probe`-Konsolenbefehl. Liest, mutiert nichts, wirft nicht — auch nicht, wenn
es zur falschen Zeit aufgerufen wird. Jede Frage wird unabhängig beantwortet, ein
fehlender Dependency darf die anderen fünf nicht mitreißen.

**Sieben Fragen, nicht sechs:** Q0 (Identität — die Phase −1 geändert hat), Q1
Frontier, Q2 Population, Q3 Inventar, Q4 Remote-Player, Q5 Wirtschaft, Q6
World-Ownership.

Der Kern ist der Vergleich: `__mpProbe()` in **beiden** Tabs, dann die
`comparable`-Felder diffen. Ein einzelner Client, der meldet „die Frontier
existiert", beweist nichts.

⬜ **Offen:** nie ausgeführt. Erfordert Server + zwei Tabs.

---

### Phase 1 — WorldObjectStore + Halter-Lock ✅ (fertig)

Siehe Abschnitt 1. Zwei Beispiele, die jetzt funktionieren und vorher nicht
konnten:

1. Spieler 1 greift eine Kiste und bewegt sie. Spieler 2 sieht die Bewegung live.
2. Spieler 2 versucht, dieselbe Kiste zu schieben. Er kann es nicht, und wenn
   er es mit manipulierten Koordinaten versucht, wird das Delta auf das
   Tempo-Budget geklemmt.

Kein Produktivcode offen. Der Testlauf steht aus (siehe Abschnitt 5).

---

### Phase 2 — ActorRuntime auf Mengen-Semantik ✅ (fertig)

**Der Fund, den die Recherche nicht hatte:** `updateActorRuntimeForRound` wurde
**nirgends im Produktivcode aufgerufen** — nur in seinem eigenen Unit-Test. Der
Actor-Runtime war gebaut, gehostet und broadcast-fähig, aber kein Server-Tick
hatte je einen Actor fortgeschrieben. Das ist *der* Grund, warum die Frontier-Mobs
clientseitig bleiben mussten. **[V]**

**Umgesetzt:**
1. `ensureInstance` / `ensureInstanceCount` / `trimProfile` / `destroyProfile`.
   Instanz-Ids sind `profileId#n` mit Zähler, **nicht** zufällig — Spawn-
   Reihenfolge muss für den Determinismus-Hash reproduzierbar sein.
2. `updateActorRuntimeForPopulations` iteriert über alle Profile. Der alte
   Singleton-Aufrufer ist jetzt ein dünner Wrapper darüber, damit die beiden
   Implementierungen nicht auseinanderlaufen können.
3. `hasActiveActors()` bleibt das globale Gate — bei Mengen-Semantik ist die
   Frage, ob *irgendein* Actor lebt.
4. `FrontierServerMob.ts`: **ein** Mob. Nicht mehr. Das Sprint-Ziel verlangt einen
   funktionierenden serverautoritativen Mob, bevor der Pack portiert wird.

**Beim Aufräumen gefunden und behoben:** `endRound` rief `destroyActor(profileId)`,
was bei Instanzen *nichts* entfernt hätte. Jetzt `destroyProfile` + Memory-Prune.

---

### Phase 3 — Frontier-PackRuntime ✅ (Port gebaut **und** verdrahtet)

**Es ist ein Port, kein Move.** Kein einziger Client-Import. `FrontierPackSystem`,
`FrontierCrowdSystem`, `FrontierPackSpawner` bleiben clientseitig für den
Singleplayer-Fall, und der Server teilt sich keine Zeile mit ihnen. **[V]**

**Umgesetzt:**
- Shared Zones, keine Per-Player-Phasing — die Entscheidung aus dem Gedächtnis
  (`aurelia-design-decisions.md` §2). Eine Zone gehört einem Ort, nicht einem
  Spieler; sonst sieht A Mobs, die B nicht sieht, und A's Treffer landen auf
  Dingen, die B nicht kennt.
- SoA von Anfang an (`Float32Array` / `Uint8Array`), **nicht** nachträglich. Die
  Behauptung „allokationsfrei" galt für das Client-Original; sie überträgt sich
  nicht auf eine Neuimplementierung, also wurde sie nicht übernommen, sondern
  messbar gemacht (`getDiagnostics().occupancyRatio`).
- Aggro-Stickiness: ein Mob verliert sein Ziel nicht in dem Frame, in dem der
  Spieler aus der Reichweite läuft. Ohne das zieht ein Kreis-laufender Spieler
  den ganzen Pack durch ständige Zielwechsel, und jeder Wechsel setzt das
  Positionsziel zurück — der Mob zuckt sichtbar, statt zu verfolgen.
- Trennung **vor** Integration. Sonst bewegt Separation Mobs ohne Kollisionsprüfung
  in Wände, und der Integrator muss gegen eine Mauer auflösen, die er nie sah.
- Melee mit 0,9-s-Gate. Ein Treffer pro Tick bei 60 Hz wären 60 Treffer pro
  Sekunde — ein anderes Spiel als das, was die Client-Schadenszahlen beschreiben.
- Snapshot mit **HP-Delta-Gating**: nur veränderte Mobs tragen `h`. Das ist die
  eigentliche Bandbreiten-Ersparnis, und `dirtyRatio` im Diagnostik-Dump ist die
  Zahl, die offene Frage 3 beantwortet.
- 20 Hz als *Parameter*, nicht Konstante — offene Frage 1 war genau diese Zahl.
- Client-Interpolator mit einem Frame Verzögerung. Zwei Bugs sind dort explizit
  abgedeckt: ein neuer Mob wird an der Serverposition gezeichnet, nicht aus
  (0,0,0) eingeblendet; und die Winkel-Interpolation nimmt den kurzen Weg, sonst
  dreht ein Mob von 179° auf −179° eine volle Umdrehung statt zwei Grad.
- Despawn braucht `full: true`. Ein Delta-Snapshot kann einen Tod nicht ausdrücken
  — Abwesenheit ist kein Feld — also bleibt ein serverseitig getöteter Mob sonst
  auf dem Client und läuft auf eine Position, die er nicht mehr hat.
- **Mobs sind beschießbar.** `raycastMobs` ist ein eigener Zylinder-Test gegen
  die Archetyp-Radien, damit ein Elite wirklich leichter zu treffen ist als ein
  Grunt. Er ist bewusst *nicht* über die Collision-Authority gelöst: 256 Mobs
  als Collider zu registrieren hieße 256 Upserts *und* Removes pro Despawn und
  würde Mobs außerdem Spielerbewegungen blockieren — eine Balance-Entscheidung,
  die niemand getroffen hat.
- Die Geometrieprüfung sitzt in der Session, nicht im Pack. Ein Mob-Raycast ohne
  Wandprüfung ließe Spieler durch Gebäude schießen, und das wäre in einem Test
  unsichtbar, der nur prüft „hat der Strahl einen Mob erreicht".

**Der Schichtentrennung zuliebe umgebaut:** `FrontierPackPresenter` importierte
zuerst direkt aus `server/src/actor/`. Das hätte die gesamte Pack-Simulation in
den Client-Bundle gezogen — ein Layering-Verstoß, der in diesem Projekt schon
einmal zugeschlagen hat. Der Split ist jetzt dreifach:

| Teil | Ort | Warum |
| --- | --- | --- |
| Wire-Format, Archetypen, Bitmaske | `packages/shared-contracts/src/gameplay/frontier-pack.ts` | Beide Seiten müssen identisch dekodieren. Zwei Hand-Codecs driften exakt wie die Plus-Bänder. |
| Sende-Seite (`PackSnapshotSender`) | `server/src/actor/FrontierPackSnapshot.ts` | Nur der Server entscheidet, was repliziert wird. |
| Empfangs-Seite (`PackSnapshotInterpolator`) | `client/src/2-systems/gameplay/systems/frontier/FrontierPackInterpolator.ts` | Reine Bildschirmwahrheit. Ein Client, der sich selbst über seine Interpolation anlügt, gewinnt nichts — der Server liest nie eine Position, die er nicht gesendet hat. |

`FrontierPackRuntime.ts` führt die Archetyp-Tabelle **nicht** mehr selbst; es
importiert und re-exportiert sie. Zwei Tabellen wären eine zweite Wahrheit für
„welche Mobs gibt es".

**Verdrahtung** in `bootstrapClientRuntime.ts`:
- Der Presenter wird beim Boot erzeugt, **nicht** beim Launch. Eine Aurelia-Welt
  braucht Sekunden zum Bauen, und der Socket kann in diesem Fenster bereits
  Pack-Snapshots schicken — ein Snapshot, der vor dem Presenter eintrifft, ist
  ein Mob, den nie jemand zeichnet.
- `frontier_pack_snapshot` → `presenter.pushSnapshot(...)`. `MultiplayerClient.on`
  gibt `void` zurück, also wird der Listener per `off` von Hand abgemeldet;
  sonst schiebt ein Reload weiter Snapshots in einen entsorgten Interpolator.
- Pro Frame als `auxiliarySystem` `frontierPack`, **nach** `aureliaFrontier`, damit
  die Mob-Meshes zuletzt geschrieben werden.
- `collectPackPlayerViews()` liest den letzten autoritativen Snapshot, **nicht**
  den EntityManager: der Snapshot IST die Serversicht, der EntityManager ist
  die Meinung dieses Clients davon — ein Frame hinten, und bei einer Korrektur
  kurz falsch. Ein Mob, der der hängenden Kopie nachläuft, sieht aus, als
  verlöre er das Interesse an seinem Ziel. Ein Spieler ohne Transform wird
  **übersprungen**, nicht auf (0,0,0) defaultiert — sonst steht ein Phantom mitten
  in der Zitadelle und der halbe Pack läuft darauf zu.
- `__getFrontierPackStats()` für F12. `getInterpolatedLiveCount()` ist bewusst
  getrennt von `getVisualCount()`: die beiden divergieren genau dann, wenn etwas
  kaputt ist, das einen Namen verdient.

**Noch offen, bewusst nicht überstürzt:**
- Die Mobs sind Boxen, keine Prefabs. Das `renderData` des Archetyps benennt ein
  Primitiv, kein Prefab. Der echte Pfad gehört auf die Archetyp-Tabelle des
  Servers, nicht in den Renderer.
- Die Bandbreite ist ungemessen. 10 Zonen mit den authored `populationCap`
  (Summe 85 Mobs) liegen unter `MAX_FRONTIER_PACK_ACTORS` (256), aber 85 Mobs
  an 20 Hz ist eine andere Frage als 8. Erste Messung nach dem Testlauf.

**Zonen-Tiers: erledigt, und zwar durch Umzug statt durch Kopieren.** Die
Zonentabelle lag im Client (`4-runtime/content/AureliaSpawnZones.ts`) und der
Server konnte sie nicht lesen — also stand dort `tier: 1` fest, und ein Spieler
in Verdant Hollow (Level 12) wäre Level-1-Mobs begegnet. Das war keine
konservative Default, sondern eine zweite, falsche Antwort auf „wie schwer ist
dieses Viertel".

Die Tabelle ist jetzt `packages/shared-contracts/src/world/aurelia-zones.ts`,
und der Client-Pfad bleibt als Re-Export-Hülle bestehen, damit die acht
Importstellen unverändert bleiben. Sie ist authored Content ohne
Engine-Imports — deshalb kostet der Umzug keine Schichtung: der Server liest
Daten, nicht Verhalten.

Damit liest `_armFrontierPackZones` jetzt die echten Werte: `tier` aus
`zone.level`, `populationTarget` aus `zone.populationCap` (4–14), Zentrum und
Radius aus der Tabelle. **Das Per-Player-Ring-Verfahren ist weg** — es
erzeugte eine Zone pro Spieler und damit genau das Per-Player-Phasing, das die
Architektur verbietet: bei zwei Spielern 200 m auseinander wären es zwei
Populationen gewesen, von denen jeder nur die eigene Hälfte gesehen hätte.

---

### Phase 4 — Wirtschaft, Loot, Progression ✅ Logik, ✅ Serverquelle

1. ✅ Drop-Tabellen serverseitig, gewichtet, deterministisch, mit
   `nothingChance` und `rollsPerKill`.
2. ✅ `item_pickup_intent` validiert Reichweite (3 m) **und** Cooldown (2,5 s pro
   Drop, nicht pro Spieler — sonst leert eine Gruppe eine Leiche nacheinander).
3. ✅ Der Schmied-Rollenwurf ist serverautoritativ. Die Plus-Bänder sind
   **dupliziert**, nicht geteilt: die Spielquote muss vorhersagbar sein, und ein
   gemeinsames Modul wäre eine Datei, die der Client ändern kann. Der
   **Drift-Test** in `FrontierSmithRoll.test.ts` ist der einzige Schutz — er
   pinnt beide Kopien feldweise.
4. ✅ `ServerInventoryWriter` — der fehlende Schalter. `creditItem` in
   `GameSession` war ein No-op, der `false` zurückgab, also lag jeder Drop am
   Bodden und war nicht aufnehmbar.
5. ⬜ `AureliaEconomyService` als Read-Only-Spiegel — nicht angefasst.

**Der Stacking-Fehler, der diesen Schalter nicht-trivial macht.** `InventoryManager.giveItem`
**stackt**: Es sucht ein vorhandenes Fach desselben Typs mit Platz und erhöht die
Menge, und der gepushte Datensatz hat **kein `metadata`**. Ein +12-Schwert in
einem Inventar mit drei +0-Schwertern ergibt also **ein** Schwert mit Menge 4 und
ohne Enhancelevel. Der Wurf ist geworfen, der Drop ist konsumiert, und das
Schmied-Ergebnis ist weg — **ohne Fehler irgendwo**. Ein stiller
Wirtschaftsfehler, der einen Playtest übersteht, weil der Spieler sieht „ich
habe das Schwert bekommen".

Deshalb ruft der Writer `giveItem` **nie** für Items mit Metadaten auf. Er hat
zwei Pfade: `givePlain` (darf stacken, weil ein Item ohne Instanzzustand nichts
zu verlieren hat) und `giveInstance` (nie stacken). Und das Level wird
**verworfen, nicht geklemmt** — geklemmt wäre die richtige Wahl für eine
Bewegungs-Delta (der Spieler hat das Objekt schon bewegt) und die falsche für
eine Zahl, die eine Belohnung entscheidet.

**Die Reihenfolge beim Tod, nicht beim Aufnehmen.** `attemptSmithRoll` läuft,
wenn der Mob stirbt, also lange bevor jemand zur Leiche läuft. Wäre der Wurf
beim Aufnehmen, könnte ein Spieler durch Weggehen und Zurückkommen neu würfeln,
und wer einen Drop aufhebt und wieder fallen lässt, bekäme beim Rückweg zum
Kadaver ein anderes Item. Die Quote reist deshalb im `FrontierLootDrop` mit und
wird auf dem World-Object persistiert, nicht neu berechnet.

**Was das nicht löst:** `prisma/schema.prisma` hat **kein** Inventar-Modell. Der
`InventoryManager` schreibt in einen eigenen Disk-Store. Für einen Sprint mit
zwei Spielern in einer Session ist das richtig; es ist keine Persistenz über
Sessions hinweg, und das ist eine offene Frage, keine erledigte.

**Was Phase 0 Punkt 3 klären muss:** Trägt das Inventar-Grid einen Server-Key pro
Item, und tragen die Server-Mutations-Endpunkte (`move`/`equip`/`drop`) ein
Metadaten-Bag? Das Plus-Level lebt heute ausschließlich in `GridItem.metadata`
und damit ausschließlich im Client. **[V]**

**Healthbars über beide Mob-Populationen — erledigt (Phase 3/4).** Es gibt jetzt
zwei Packungen, die nichts voneinander wissen: die lokalen `DummyEnemySystem`-
Dummies (Singleplayer, das was der Director liefert) und den serverautoritativen
Pack aus `FrontierPackPresenter`. Für einen Spieler ist beides dasselbe — ein
Gegner mit Healthbar — also laufen beide durch **einen** Overlay und **einen**
Slot-Pool.

Drei Entscheidungen, die nicht offensichtlich waren:

1. **`releaseStaleSlots()` läuft einmal pro Frame, nach beiden Quellen.** Der
   naheliegende Fehler ist, die Freigabe in die Quell-Schleife zu ziehen — dann
   gibt die zweite Quelle genau die Slots frei, die die erste gerade belegt hat,
   und die zweite Hälfte des Frames hebt die erste auf. „Eine Generation, viele
   Quellen" bedeutet nur dann etwas, wenn die Freigabe am Ende steht.
2. **Der Pool ist gedeckelt (`MAX_BAR_SLOTS = 64`).** `maxDistance` begrenzt
   schon die *sichtbaren* Bars, also ist die Kappung kein Render-Budget,
   sondern eine Wächter gegen unbegrenztes Wachsen bei churnenden Ids. Zwei
   Quellen, die beide Ids verbrauchen, wachsen den Pool um zwei pro Ereignis,
   wo eine Quelle um eins wuchs. Über der Kappung fällt die Bar weg, statt die
   nächstgelegene bestehende umzubelegen — Umbelegen macht eine sichtbare Bar
   zwischen zwei Mobs flackern.
3. **`pack:<index>` als `visualEntityId`.** Zwei Mobs mit demselben Schlüssel
   teilen sich stillschweigend eine Bar und flackern zwischen sich. Der
   Namensraum macht die Kollision unmöglich, statt sie zu dokumentieren.

Der Presenter liest für die Bars den **Mesh-Cache**, nicht den Interpolator: die
Bar braucht die Position, die der Spieler *sieht*, und der Puffer ist per
Design einen Tick hinten. Eine Bar an einer veralteten Position löst sich in
Nahdistanz sichtbar von ihrem Mob.

---

### Phase 5 — Physik-Simulation (nur Phase 1, nicht im Sprint) ⬜

Momentum, Werfen, Stapeln, Liegen, Reibung. Ein Validator reicht für „zwei Spieler
können dieselbe Kiste greifen" — er reicht nicht für „das fühlt sich richtig an".
**Ausdrücklich außerhalb des Sprint-Ziels.**

---

## 4. Kriterien für „zwei Spieler funieren"

Das Sprint-Ziel, wörtlich. Jede Zeile muss im Browser mit zwei Tabs bestätigt sein,
nicht in einem Test. **Nichts davon ist bisher bestätigt.** Rund 100 Tests sind
geschrieben, **keiner wurde je ausgeführt** — es steht kein Terminal zur
Verfügung. `get_errors` ist die einzige Prüfung, und die beiden bekannten Grenzen
gelten: sie prüft **keine** webpack-Modulauflösung, und ihr Cache ist stale.

### World-Ownership (Phase 1) — die vollständigste Gruppe

- [ ] Zwei Clients verbinden sich mit derselben Session.
- [ ] Spieler A greift eine Kiste, bewegt sie — Spieler B sieht es live.
- [ ] Spieler B kann dieselbe Kiste nicht greifen, solange A sie hält.
- [ ] Spieler A lässt los — Spieler B kann sie sofort greifen.
- [ ] Spieler A trennt die Verbindung mitten im Tragen — die Kiste ist danach
      **nicht** dauerhaft gesperrt.

Die letzten drei prüfen exakt das, was vor Phase 1 kaputt war. Kein Code-Pfad
kann sie beantworten — nur der Blick auf zwei Bildschirme.

### Identität und Frontier (Phasen −1 und 0)

- [ ] `__mpProbe()` meldet in **beiden** Tabs Q0 `ok` (echte Session-ID, kein
      `local_freeplay_player`).
- [ ] Q1 `comparable` ist in beiden Tabs **identisch** — das beweist oder
      widerlegt „einmal oder pro Client gebaut".
- [ ] Beide sehen die andere Spielfigur und deren Position (Q4).

### Mobs (Phase 3) — ⚠️ Server und Darstellung stehen, Fire-Intent steht

- [ ] Beide Clients sehen denselben Pack.
- [ ] Die Mobs bewegen sich flüssig, nicht in Stufen.
- [ ] Ein Mob lässt sich töten.
- [ ] Beide sehen denselben Loot-Drop.

Der Server-Pfad für „töten" ist vollständig: `raycastMobs` findet den Mob,
`damageMob` zieht HP ab, der Wurf legt den Drop an, `_broadcastPackSnapshot`
schickt den Tod. Die ersten beiden Punkte sind jetzt **technisch erreichbar** —
der Presenter ist verdrahtet, die Snapshots laufen über `frontier_pack_snapshot`
in den Interpolator, und `__getFrontierPackStats()` zeigt, ob überhaupt etwas
ankommt. **Bestätigt ist davon nichts.**

**Treffer-Feedback, Phase 3:** Der Client kann einen Pack-Treffer *nicht*
vorhersagen — der Mob ist nicht in der Physics-Raycast-Kette und seine Position
gehört dem Server. Also produziert ein Schuss, der einen Mob trifft, lokal
gar kein Treffer-Event, und das Fadenkreuz bleibt tot, während die HP-Leiste
runtergeht. Das liest sich wie ein Desync, nicht wie Latenz.

Der Server schickt den Treffer deshalb auf der Schuss-Nachricht zurück
(`mobHit`), und **nur an den Schützen**. `shotId` ist der Korrelationsschlüssel
und steckt schon in derselben Nachricht — ein separates Event könnte bei einem
schnellen Automatengewehr nach dem nächsten Schuss eintreffen und den falschen
Treffer dem falschen Schuss zuordnen. Genau das ist der Grund, warum hier kein
zweiter Kanal entstanden ist.

`MultiplayerClient` prüft den Absender, bevor `frontier_pack_hit` feuert. Eine
Trefferbestätigung für die Kugel eines anderen Spielers würde ein Fadenkreuz
aufleuchten lassen, das der Spieler nicht verdient hat.

### Loot (Phase 4) — ⚠️ Kette steht, Ende nicht verifiziert

- [ ] Ein Loot-Drop erscheint für beide Clients.
- [ ] Ein Spieler kann ihn aufnehmen.

**Der zweite Punkt wird derzeit immer scheitern**, mit der Begründung
`drop_not_found` — weil `creditItem` bewusst `false` liefert. Das ist der
dokumentierte Blocker, kein Fehler.

---

## 5. Verifikation

> ⚠️ **Keiner dieser Tests wurde ausgeführt.** Das Terminal ist nicht verfügbar.
> Sie sind geschrieben, kompilieren und sind abhängigkeitsfrei — aber
> „kompiliert" ist nicht „grün". Starte sie zuerst.

**Die neuen Tests** (rund 110 an der Zahl, keine WebSocket, keine Session nötig):

```
node .\node_modules\vitest\vitest.mjs run --config test/vitest.config.ts `
  test/server/WorldObjectStore.test.ts `
  test/server/WorldObjectCommands.test.ts `
  test/server/FrontierPackRuntime.test.ts `
  test/server/FrontierPackSnapshot.test.ts `
  test/server/FrontierSmithRoll.test.ts `
  test/server/ItemPickupCommands.test.ts `
  test/server/ServerInventoryWriter.test.ts `
  test/server/AureliaMultiplayerEntryPoint.test.ts `
  test/client/GameLaunchCoordinator.multiplayer.test.ts `
  test/client/FrontierPackPresenter.test.ts `
  test/client/FrontierPackInterpolator.test.ts `
  test/client/EnemyHealthBars.multiSource.test.ts `
  test/shared/aurelia-zones.test.ts `
  --reporter=verbose
```

`AureliaMultiplayerEntryPoint.test.ts` und
`GameLaunchCoordinator.multiplayer.test.ts` sind die beiden wichtigsten: sie
pinnen die sieben stillen Fehler aus Abschnitt 5a — ein unbekanntes
`mapColliders`-Id liefert leise keine Geometrie, ein fehlender Frontier-Fall in
`getDefaultSpawnPointsForMap` legt beide Spieler in die Zitadelle, und der
`allowInGame`-fehlende Reset lässt den Frontier-Build nie laufen.

**Die Regressionswächter** — die sagen, ob der Umbau etwas Bestehendes gebrochen
hat. `GameSession.test.ts` berührt `worldObjects`, `handleAction`, `removePlayer`
und `endRound`; `TickRuntime.test.ts` pinnt den Singleton-Pfad, der in Phase 2 zu
einem Wrapper wurde; `AuthoritativeActorRuntime.test.ts` pinnt `ensureSingleton`.

```
node .\node_modules\vitest\vitest.mjs run --config test/vitest.config.ts `
  test/server/GameSession.test.ts `
  test/server/TickRuntime.test.ts `
  test/server/AuthoritativeActorRuntime.test.ts `
  test/server/LegacySessionActions.test.ts `
  --reporter=verbose
```

**Reihenfolge:** erst die Wächter. Wenn `TickRuntime` rot ist, war der Singleton-
Wrapper falsch, und alle anderen Tests sind zweitrangig.

**Typecheck:** `get_errors` über `server/src`, `client/src` und `test` —
sauber. **[V]** Das ist aber der *schwächste* der drei Checks; siehe Abschnitt 6.

**Nicht automatisiert prüfbar:** Der Browser-Durchlauf aus Abschnitt 4. Ein
Integrationstest mit zwei echten Sockets wäre die bessere Investition, aber
außerhalb dieses Sprints.

### Reihenfolge für den ersten Lauf

0. **Server auf `ws://localhost:8080` laufen lassen.** Das ist die
   Voraussetzung, an der der halbe erste Versuch gescheitert ist. Der
   `closeCode: 1006` ohne Reason-String bedeutet *nicht* „flüchtiges Netz",
   sondern in aller Regel: es lauscht nichts auf dem Port. Siehe 5a.
1. Regressionswächter (oben). Bei Rot: nicht weitermachen.
2. Neue Tests. Bei Rot: welcher Fehler?
3. Server starten, zwei Tabs — **URLs aus Abschnitt 5a**, nicht den
   Standard-Autostart. Der Sprint-Entry-Point ist `?autostart=host`
   `&map=aurelia_frontier`; `?autostart=aurelia` ist der *Singleplayer*-Pfad und
   sieht in der Konsole täuschend ähnlich aus. Der Host-Dialog öffnet sich
   vorbelegt — **`START SERVER` bestätigen**, sonst wird nichts gehostet.
4. `__mpProbe()` in **beiden** Tabs, `comparable`-Felder diffen.
5. Kiste greifen, gegen den zweiten Client prüfen.
6. Mob suchen, schießen, prüfen, ob die HP-Leiste auf **beiden** Clients fällt.

---

## 5a. Der Entry Point — zwei Spieler in die Frontier

Es gibt keine neue Taste und keinen neuen Menüpunkt. Der Weg existierte bereits;
was fehlte, war, dass die Frontier **nicht als spielbare Lobby-Map erkannt**
wurde. Der Server kann jetzt eine Frontier-Session starten.

### Zwei Tabs

**Schritt 0 — Server muss laufen.** Sonst steht der Browser in einem grauen
Viewport und der `1006` sieht nach Netzwerk aus. Siehe „`closeCode: 1006` heißt:
es lauscht nichts" unten.

**Tab 1 (Host):**
```
?autostart=host&player=Host&room=Frontier&map=aurelia_frontier&maxPlayers=2&bots=0
```

**Tab 2 (Joiner):**
```
?autostart=join&player=Joiner
```

`maxPlayers=2` und `bots=0` sind wichtig, sonst startet der Lobby die Runde
automatisch, sobald der Host allein ist, und der Joiner kommt zu spät. `forceStart`
ist standardmäßig an; `forceStart=0` wartet auf den zweiten Spieler.

### Warum `map=aurelia_frontier` der ganze Trick ist

Die Frontier ist eine **Map**, kein Modus. Der Modus bleibt `ffa` — es gibt keine
Rundenstruktur, die man gewinnen könnte. Mit `map=aurelia_frontier` erkennt der
Server die Session über `isAureliaFrontierSession()` und damit:

- `FrontierPackRuntime` wird mit den zehn authored Zonen scharf,
- `_placeLootDrop` erzeugt echte Drops,
- `resolveMobHit` macht Mobs beschießbar,
- `GameSession._armFrontierPackZones` liest `level` und `populationCap`.

### Was dabei kaputt war und behoben wurde

Acht Fehler. Die ersten vier sind die Server-Seite, die letzten vier sind die,
die der erste Browserlauf gezeigt hat — grauer Screen und fehlender
Charakterbildschirm. **Alle acht sind ohne Fehlermeldung durchgelaufen.**

1. **Der Server kannte keine Frontier-Geometrie.** `getMapCollisionLayout` gab für
   eine unbekannte Map `{ boxes: [] }` zurück — kein Fehler, kein Abbruch. Die
   Session wäre verbunden gewesen, hätte zehn Zonen scharfgeschaltet und wäre
   komplett kollisionslos gewesen. Die Frontier hat jetzt eine echte Layout-
   Quelle: die Level-Barriere aus `AURELIA_PLAYABLE_HALF`, dieselbe Konstante,
   die der Client benutzt. Sie liegt jetzt in `shared-contracts`, weil eine
   client-eigene Kopie von „wie weit kann man laufen" eine Kopie ist, die der
   Client ändern kann.
2. **Spawnpunkte mitten in der Zitadelle.** `getDefaultSpawnPointsForMap` hatte
   keinen Frontier-Fall, also fiel Aurelia auf den generischen Arena-Ring
   zurück: acht Punkte auf einem Kreis um den Ursprung — das ist die Mitte der
   Crownspire-Zitadelle. Jetzt wird aus der Zonentabelle abgeleitet, ein Anker pro
   *unverschlossener* Zone (heute einer), 16 Punkte auf einem engen 3-m-Ring. Der
   Ring ist eng, weil das Terrain dort begehbar ist und der Spiral-Search des
   Clients den Rest korrigiert.
3. **`registerModeSpawnPoints` überschrieb den richtigen Spawnpunkt.** Der
   MP-Launch rief es mit `'default'` auf und hätte damit die Arena-Ringe auf den
   von `buildMatchLevel` korrekt gesetzten `AURELIA_STARTING_SPAWN` gelegt. Der
   Frontier-Fall steht jetzt ganz oben in der Methode.
4. **`activateGameMode('round')` auf einer offenen Welt.** Kein Runen-Timer, kein
   Kill-Limit, kein Gewinner — nur ein Countdown, der die Session nach drei
   Minuten beendet und einen Spieler zum Sieger einer Welt erklärt, in der er
   gerade erst angekommen ist. Der Frontier-Zweig aktiviert jetzt
   `AURELIA_FRONTIER_MODE_ID`, was auch die Frontier-HUDs einschaltet.
5. **Der Reset wurde verweigert.** `startMultiplayerMatch` rief
   `hardResetRuntimeState(...)` **ohne** `allowInGame`. Die Methode verweigert
   den Reset aber ausdrücklich, wenn der Client in einer Spiel-Sitzung ist — und
   das ist der Host zum Zeitpunkt des Match-Starts zwangsläufig. Ergebnis: Reset
   übersprungen, altes Level montiert, Frontier-Build lief nie, **kein Logeintrag**.
   Jeder andere Launch-Pfad in derselben Datei hatte das Flag; der MP-Pfad war
   die einzige Ausnahme.
6. **Der Frontier-Build lief nicht awaited.** `buildMatchLevel` gibt für die
   Frontier bewusst einen *leeren Platzhalter* zurück und startet den echten
   Build als schwebendes Promise — richtig für einen Aufrufer, der die Welt noch
   nicht braucht, falsch hier. Der MP-Patch hat danach Kamera, Spieler und HUD
   in eine Szene ohne Inhalt gesetzt. Jetzt nimmt der MP-Pfad denselben
   gestagten `buildAureliaFrontierAsync`-Pfad wie der Singleplayer-Launch, mit
   Ladebildschirm und `yieldToFrame` zwischen den Stufen.
7. **Ein fehlgeschlagener Build hätte den Ladebildschirm hängen lassen.**
   Der Frontier-Build läuft über mehrere Sekunden; wirft er, bleibt der Balken
   für immer stehen. Jetzt wird der Fehler geloggt, der Bildschirm ausgeblendet,
   eine Notification gezeigt — und die Sitzung bleibt am Leben.
8. **Der Multiplayer hatte keinen Charakterbildschirm.** Richtig war die
   Beobachtung, dass er fehlen *muss*: der Frontier-Pfad nimmt dem Spieler eine
   Identität, die er nie gewählt hat, und die das Backend für den Rest der
   Sitzung mitführt. Das Gate steht jetzt in `runMultiplayerMatchLaunch` —
   bewusst **vor** `hardResetRuntimeState`, weil der Reset genau die
   Zustandspfade räumt, in die das Gate schreibt; ein Gate dahinter würde sich
   von seinem eigenen Launch wieder auslöschen. Abbruch führt zurück in die Lobby,
   ohne eine Runde zu starten.

### Der graue Screen als Debugging-Werkzeug

Ein grauer Bildschirm mit funktionierendem Viewmodel bedeutet: **Spielsysteme
laufen, Welt existiert nicht.** In diesem Build gab es dafür mindestens drei
unabhängige Ursachen, die von außen identisch aussehen. Deshalb loggt der
Frontier-MP-Launch jetzt zwei Zeilen:

```
[GameLaunch] Frontier MP launch trace   { map, mode, sessionId, late, connected,
                                          hasAsyncBuilder, collisionLayout }
[GameLaunch] Frontier MP world ready    { children }
```

Kommt die erste Zeile nicht, kam `GAME_START` nicht an oder wurde von einem der
Guards in `MultiplayerClient` verworfen. Kommt sie, aber `world ready` nicht,
ist der Build gescheitert — `children: 0` bei `world ready` heißt, der Build lief
durch und hat nichts erzeugt.

### `closeCode: 1006` heißt: es lauscht nichts

Der Wert, der in diesem Projekt am häufigsten falsch gelesen wird. Firefox meldet
„kann keine Verbindung aufbauen", `MultiplayerClient` meldet
`WebSocket closed { closeCode: 1006 }` — und wer daraufhin ein Netzwerkproblem
vermutet, sucht eine ganze Weile im Client nach einem nicht existierenden Bug.

`1006` ist die Browser-Synthese für „die Verbindung ist weg, bevor ein
Close-Frame kam". Bei einer Lobbynachricht heißt das praktisch immer: **der
Prozess läuft nicht.** Ports stimmen auf beiden Seiten überein — Client-Default
`wsPort: config.wsPort ?? 8080` (`NetworkConnectionResolver.ts`), Server-Default
`PORT = Number(process.env.PORT ?? 8080)` (`server/src/index.ts:59`) — deshalb
ist ein stiller Backend-Fehler die wahrscheinlichste Erklärung, nicht ein
Mismatched-Port.

Damit das nicht mehr stumm bleibt, verfolgt `MultiplayerRuntimeCoordinator`
jetzt den laufenden Lobby-Versuch und meldet den Fehler sichtbar:

- `logLobbyAttempt` schreibt **vor** dem Socket-Öffnen eine Zeile mit
  `wsUrl`, `httpUrl`, `map` und `room` — die URL *ist* die Diagnose.
- `connection_lost` (Reconnect läuft noch) zeigt eine HUD-Notification
  („Lost the server … — reconnecting…").
- `disconnected` (Reconnect-Budget aufgebraucht) zeigt eine Notification **mit
  der URL** und führt aus der Lobby zurück ins Menü, statt den Spieler in einer
  UI stranden zu lassen, die nie wieder eine Nachricht bekommt.

Zwei Feinheiten, die beim Einbauen real aufgetauft sind und die ein späterer
Bearbeiter sonst überschreibt:

- Der Versuch wird **nach** `prepareMultiplayerLobby` scharfgeschaltet. Diese
  Methode trennt einen alten Socket, und `disconnect()` emittiert `disconnected`
  — würde der Versuch vorher scharf sein, meldete der Fehlerpfad einen Server
  als tot, den wir gerade selbst abgebaut haben.
- `disconnected_by_client` wird grundsätzlich ignoriert. Es ist der eigene
  Abbruch, kein Fehler.
- Beim erfolgreichen `connected` wird der Versuch zurückgesetzt, sonst feuert
  dieselbe Meldung mitten im laufenden Spiel.

### Der graue Viewport, der gar kein Netzwerkproblem war

Der dritte graue Screen hatte eine andere Ursache als die ersten beiden — und
wurde nur gefunden, weil die beiden anderen vorher behoben waren.

`?autostart=host` rief `hideMenu()` und danach direkt `hostLobby`. Die
`ServerBrowser`-UI — die Lobby mit Charakterwahl, Raumliste, Ready — wurde
**nie geöffnet**. `showServerBrowser()` ist die einzige Stelle, die
`root.style.display = 'flex'` setzt, und der Autostart-Pfad übersprang sie
vollständig.

Der Grund, warum das so lange unbemerkt blieb: **der manuelle Multiplayer-Knopf
funktionierte.** Er läuft über `openMultiplayer()`, und das ruft
`showServerBrowser()` auf. Gleicher Code-Pfad, anderes Ergebnis — je nachdem, ob
der Klick oder die URL benutzt wurde. Ein Fehler, der nur einen der beiden
Einstiege betrifft, sieht beim Testen wie „funktioniert halt manchmal nicht" aus.

`showMultiplayerLobby` ist jetzt Teil der `DevAutostartActions` und wird vor
beiden Lobbynachrichten aufgerufen. Nebenbei ein verwandter Fehler, der dieselbe
Symptomatik erzeugt hätte: `fetchServers` prüfte nur `response.ok`. Zeigt
`httpUrl` versehentlich auf den webpack-Dev-Server, antwortet
`historyApiFallback` mit index.html und **HTTP 200** — `ok` ist wahr,
`res.json()` wirft auf `<!doctype html>`, der `catch` schluckt es, und das
Ergebnis lautet „0 Server" für ein Backend, das läuft. Der Content-Type wird
jetzt geprüft, damit dieser Fehler lesbar wird statt still.

### Der Host-Dialog war doppelt versteckt

Der nächste Durchlauf zeigte die Serverliste — korrekt für diesen Moment, aber
nicht das, was die URL versprochen hatte. Der Autostart-Pfad rief `hostLobby`
**direkt** auf, statt den Host-Dialog zu öffnen.

Das hat zwei Fehler gleichzeitig erzeugt, und beide sind stillschweigend
passiert:

1. Der Raum entstand auf dem Server, **ohne dass irgendetwas auf dem Bildschirm
   davon wusste**. Der Browser blieb auf der Serverliste.
2. Der Spieler drückte zwangsläufig `HOST GAME` — und(hostet) einen **zweiten**
   Raum, unter einem Namen, den er nie gesehen hatte. Zwei Räume, eine
   Lobby-Liste, und der sichtbare war der falsche.

Die Query-Parameter sind jetzt die **Voreinstellung** des Dialogs, nicht der
Auftrag an den Server. Ein Klick, ein Raum, und die Frontier-Map ist sichtbar
und änderbar statt in einer URL vergraben.

Für die Map wird nicht das versteckte Input-Feld direkt beschrieben, sondern der
`mousedown`-Handler des Dialogs ausgelöst. Ein Preset, das nur den Wert setzt,
würde die Vorauswahl-Zeile und die Vorschau nicht mitziehen — die Anzeige
behauptete dann eine andere Map als die, die gehostet wird.

Nebenbei: `aurelia_frontier` stand nicht in der Map-Liste des Host-Dialogs. Es
erschien nur, wenn zufällig ein Save mit diesem Namen existierte — der Dialog
konnte also strukturell nicht das hosten, wofür er gebaut wurde.

### „WebSocket error" ohne jede Information

Der nächste Fehler war die dümmste Form, die diese Kette bisher angenommen hat.
`MultiplayerClient.onerror` emittiert `{ message: 'WebSocket error' }` — **und
`MultiplayerRuntimeCoordinator` hatte dafür keinen Handler.** Die Zeile im Log
enthielt keine URL, keinen Code, keine Ursache. Drei sehr verschiedene Fehler
sehen identisch aus:

- der Port ist falsch,
- der Server läuft nicht,
- der Server läuft, lehnt aber den Pfad ab (der WebSocket-Handshake ist HTTP,
  ein abgelehnter Pfad sieht aus wie ein toter Port).

Der `error`-Handler existiert jetzt, meldet die aufgelöste URL und führt zurück
ins Menü. `onerror` ist terminal behandelt, nicht wie `connection_lost`: ein
Handshake-Fehler wird durch Retries nicht besser.

Ausgeschlossen als Ursache, nach Prüfung des Codes: Origin-Allowlist (der
Server akzeptiert `localhost:3000` explizit **und** über `isLoopbackOrigin`
jeden Loopback-Host), URL-Auflösung (Client-Default `wsPort ?? 8080`, Server
`PORT ?? 8080`), und der Login-Pfad (`_buildWebSocketUrl` hängt ein JWT nur an,
wenn eines in `localStorage` liegt).

### Die eigentliche Ursache: der Server startete nie

Die Meldung über die tatsächliche Ursache kam nicht aus dem Browser, sondern aus
dem Server-Terminal:

```
src/auth/admin-guard.ts(87,16): error TS2339: Property 'status' does not exist
  on type 'AdminGateDecision'. Property 'status' does not exist on type
  '{ allowed: true; }'.
npm --prefix server run dev exited with code 1
```

`rejectAdminRequest(res, decision: AdminGateDecision)` nimmt den **ganzen**
Union-Typ und liest dann `decision.status` und `decision.error`. Das schmalen
kann nur der Compiler — und er schmalen **an der Aufrufstelle**, nicht im
Funktionsrumpf. Im Rumpf gibt es kein erneutes `if (!decision.allowed)`, also
bleibt `status` unerreichbar. Das ist ein harter Compile-Fehler.

Die Kette, die daraus entstand:

1. `ts-node` kompiliert beim Start, wirft, der Prozess stirbt mit Exit-Code 1
2. der Port 8080 wird nie gebunden
3. der Browser sieht `1006` und meldet „Server nicht erreichbar"
4. die Fehlermeldung zeigt auf das Netzwerk, nicht auf den Build

Das ist die teuerste Fehlerklasse im ganzen Projekt: **ein Build-Fehler, der
sich als Netzwerkfehler verkleidet.** Ein Kompilierfehler ist eine Tatsache, die
man immer prüfen kann — die Frage ist nur, ob man zuerst dort nachsieht.

Geändert wurde nicht ein Cast (`as AdminGateDenial` hätte den Fehler versteckt,
nicht behoben), sondern die Signatur: der verweigernde Arm hat jetzt einen
eigenen Namen, `AdminGateDenial = Extract<AdminGateDecision, { allowed: false }>`,
und `requireAdminApi` prüft `if (decision.allowed)` **vor** dem Aufruf. Die
Vorbedingung steht damit in der Signatur statt als Annahme im Rumpf.

Zusätzlich fiel beim Lesen auf, dass `get_errors` für `admin-guard.ts`
zwischenzeitlich „keine Fehler" gemeldet hat, obwohl `ts-node` den Fehler
tatsächlich fand. Für den Server-Start ist das Terminal die Autorität, nicht
`get_errors`.

### Was der Eintritt **nicht** behebt

Der Arena-Bau pflegt die Client-Geometrie; die Frontier hat **keine** serverseitige
Gebäude-Collider. Die Level-Barriere existiert, Häuser nicht. Praktisch heißt das:
Ein Spieler kann durch ein Gebäude laufen, und `_raycastFrontierMobs` erkennt
keine Wände. Für „zwei Spieler sehen denselben Pack" ist das egal — für
„man kann nicht durch Gebäude schießen" ist es eine offene Baustelle, und sie
gehört nicht in diesen Sprint.

---

## 6. Randbedingungen dieser Umgebung

- **Kein Terminal.** Verifikation läuft über `get_errors` und Datei-Tools. Alle
  Testläufe aus Abschnitt 5 sind als Befehl notiert, aber von hier aus nicht
  ausführbar — sie müssen manuell gestartet werden.
- **Nicht auf `get_errors` allein verlassen.** Bekannte Fehlermuster in diesem
  Repo: der TS-Server löst Pfade auf, die webpack nicht auflöst; und
  `get_errors` meldet einen gebrauchten, nicht importierten Symbol nicht
  (`ReferenceError` erst zur Laufzeit).
- **Snapshot-Frequenz ungeprueft [U].** `SnapshotBroadcast.ts` wurde gelesen, die
  Delta-Kodierung und `forceFull` nicht. Für den Mob-Snapshot ist die Frequenz
  jetzt ein Parameter mit Diagnose-Ausgabe — aber gemessen ist sie nicht.

---

## 7. Offene Fragen

Vier Punkte aus der Recherche, plus drei neue. Billig zu prüfen, teuer zu
übersehen.

### Aus der Recherche, noch offen

1. **Snapshot-Frequenz und Delta-Kodierung** des *bestehenden*
   `SnapshotBroadcast`. Betrifft nicht den Mob-Kanal (der ist neu und messbar),
   sondern die allgemeine Entity-Replikation. Vor dem Skalieren klären.
2. **Bandbreite und Tick-Kosten für 50 Mobs.** Ungemessen. Der Sender
   berichtet `bytesPerSecond` und `dirtyRatio` — das sind die Zahlen, aber sie
   stehen auf Null, weil der Kanal nie gelaufen ist.
3. ✅ **Trägt das Inventar-Grid einen Server-Key pro Item?** Geklärt und
   gelöst. `InventoryManager.giveInstance` legt eine **eigene Instanz** an
   (`instanceId` aus `makeInstanceId()`) und schreibt den Metadaten-Bag mit.
   Kein clientgesendeter `enhancementLevel`: der Client kennt das Ergebnis gar
   nicht, weil `attemptSmithRoll` servereitig beim Tod läuft.
   **Neu offen:** `prisma/schema.prisma` hat kein Inventar-Modell — der Manager
   schreibt in einen eigenen Disk-Store. Für zwei Spieler in einer Session
   reicht das; über Sessions hinweg ist es keine Persistenz.

### Neu, aus dem Build

4. **Sind die SoA-Eigenschaften nach dem Port noch gültig?** **[V]** für das
   Client-Original (`Float32Array`, `MAX_ACTORS = 256`, `update()`
   allokationsfrei). Der Server-Port ist von Anfang an SoA gebaut, also muss die
   Behauptung dort *gemessen* und nicht angenommen werden —
   `getDiagnostics().occupancyRatio` ist dafür da.
5. **Trägt der Server die echten Frontier-Zonen-Tiers?** ✅ Gelöst. Die
   Zonentabelle ist nach `@shared/contracts` gewandert und `_armFrontierPackZones`
   liest jetzt `zone.level` und `zone.populationCap`. **Neu offen:** der
   Elite-Pfad ist damit *erreichbar*, aber immer noch ungetestet — die 25%-Deckel
   in `rollArchetype` sind eine Balance-Annahme, keine Messung.
6. **Wie wird ein Mob vom Client beschädigt?** ✅ Gelöst. `raycastMobs` in
   `FrontierPackRuntime`, die Geometrieprüfung in `GameSession`, und der
   `mobHit`-Echo im `player_shoot`-Event für das Fadenkreuz. **Offen:** die
   Bandbreite bei 85 Mobs (Summe der authored Caps) an 20 Hz ist ungemessen.
7. **Replizieren die Plus-Bänder drift-frei?** Der Drift-Test deckt die
   Tabellenabweichung ab, aber nicht den Fall, dass jemand eine der beiden
   Kopien editiert und den Test nicht mitlaufen lässt. Ein CI-Hook wäre die
   Absicherung.

---

## 8. Verwandte Stellen

| Thema | Ort |
|---|---|
| Store (alle Regeln) | `server/src/world/WorldObjectStore.ts` |
| Kommandos (Transport) | `server/src/gameplay/WorldObjectCommands.ts` |
| Map-Facade | `server/src/world/WorldObjectMapView.ts` |
| Launch-Blocker (Phase −1) | `client/src/4-runtime/runtime/GameLaunchCoordinator.ts` |
| Diagnose-Probe (Phase 0) | `client/src/4-runtime/diagnostics/debug/MultiplayerDiagnosticProbe.ts` |
| Erster Server-Mob (Phase 2) | `server/src/actor/FrontierServerMob.ts` |
| Instanz-Semantik (Phase 2) | `server/src/actor/AuthoritativeActorRuntime.ts` |
| Multi-Profil-Tick (Phase 2) | `server/src/session/tickRuntime.ts` |
| Pack-Port (Phase 3) | `server/src/actor/FrontierPackRuntime.ts` |
| Shared Contract (Phase 3) | `packages/shared-contracts/src/gameplay/frontier-pack.ts` |
| Snapshot-Sendeseite (Phase 3) | `server/src/actor/FrontierPackSnapshot.ts` |
| Snapshot-Empfangsseite (Phase 3) | `client/src/2-systems/gameplay/systems/frontier/FrontierPackInterpolator.ts` |
| Mob-Darstellung (Phase 3) | `client/src/2-systems/gameplay/systems/frontier/FrontierPackPresenter.ts` |
| Zonentabelle (Phase 3) | `packages/shared-contracts/src/world/aurelia-zones.ts` |
| Healthbar-Overlay (Phase 3/4) | `client/src/4-runtime/ui/EnemyHealthBars.ts` |
| Server-Inventar-Writer (Phase 4) | `server/src/gameplay/ServerInventoryWriter.ts` |
| Drop-Tabellen (Phase 4) | `server/src/actor/FrontierLootTable.ts` |
| Pickup-Intent (Phase 4) | `server/src/gameplay/ItemPickupCommands.ts` |
| Schmiedwurf (Phase 4) | `server/src/gameplay/FrontierSmithRoll.ts` |
| Alles verdrahtet hier | `server/src/core/GameSession.ts` |
| Client-Writer-Regel | `client/src/2-systems/gameplay/game/WorldObjectAuthorityService.ts` |
| Physgun-Intent | `client/src/2-systems/gameplay/systems/interaction/PhysGunSystem.ts` |
| Inventar-Quelle | `client/src/2-systems/gameplay/systems/inventory/InventoryGridManager.ts` |
| Lobby-Kanal | `server/src/index.ts` |
| Architektur-Recherche | `docs/AURELIA_MULTIPLAYER_ARCHITECTURE.md` |
