# AURELIA MULTIPLAYER — Architektur & Umsetzungsplan

**Status:** Entwurf, nicht implementiert.
**Stand:** v0.3.1, Session vom 2026-09-28.
**Zweck:** Aurelia Frontier so auf echten Multiplayer umstellen, dass zwei verbundene
Spieler dieselbe Welt sehen, gemeinsam darin kämpfen und die Manipulationen des
anderen live beobachten.

---

## 0. Wie dieses Dokument zu lesen ist

Jede Aussage ist markiert:

| Marker | Bedeutung |
|---|---|
| **[V]** | **Verifiziert** — im Code gelesen, mit Datei- und Zeilenverweis |
| **[U]** | **Unverifiziert** — plausibel, aber nicht gelesen. Vor Umsetzung prüfen |
| **[A]** | **Annahme** — aus dem Plan übernommen, nicht gegen Code geprüft |

Das ist nicht Pedanterie. Zwei der vier Säulen im zugrunde liegenden Plan beruhen auf
Annahmen, die der Code widerlegt, und die Korrektur verändert den Aufwand um eine
Größenordnung. Wer sie nicht prüft, baut an der falschen Stelle.

---

## 1. Ausgangslage

### 1.1 Was Aurelia heute ist

Aurelia Frontier ist ein **clientseitiges Erlebnis**. Die Frontier wird von
`AureliaFrontierRuntimeDirector` aufgebaut; Mobs entstehen über `packSpawnPort` →
`DummyEnemySystem`, ein Client-System. **[V]**

- `server/src/` enthält **keinerlei Frontier-Code** — kein Pack-Runtime, kein Loot,
  kein Eliten-Modifier, kein Schmiedpfad. **[V]** (Verzeichnis `server/src/gameplay/`
  enthält nur `GameplayCommands.ts`, `GameplayTypes.ts`, `LegacySessionActions.ts`,
  `StatusEffects.ts`, `StatusRuntime.ts`.)
- `AureliaEconomyService` ist ein lokaler Zustandsautomat. `grantGold` ist
  ausdrücklich als Debug-/Admin-Credit dokumentiert und schreibt an der
  Farming-Telemetrie vorbei. **[V]**
- Das Inventar-Grid ist clientlokal. Die Server-Mutations-Endpunkte
  (`move`/`equip`/`drop`) tragen **kein Metadaten-Bag**, der Plus-Level eines
  Items lebt nur in `GridItem.metadata` und damit nur im Client. **[V]**

### 1.2 Der World-Object-Kanal existiert bereits — und ist client-owned

Das ist der wichtigste vorhandene Baustein und die häufigste Fehlannahme.

`WorldObjectAuthorityService` (Client) hat eine volle Transport-Pipeline:
`sendPlacedEntity` → `sendWorldObjectPlace`, `syncOwnedEntity` →
`sendWorldObjectUpdate`, `sendRemovedAuthority` → `sendWorldObjectRemove`, plus
Empfang über `spawnOrUpdateRemoteObject` / `applyRemoteUpdate`. **[V]**

Die Semantik ist der Kern des Problems:

```ts
// client/src/2-systems/gameplay/game/WorldObjectAuthorityService.ts:181
getOwnedAuthorityId(entityId: string): string | null {
  const authorityId = this.getAuthorityIdForLocalEntity(entityId);
  return authorityId === entityId ? authorityId : null;   // nur der Platzierer
}

// :407
syncOwnedEntity(entity: Entity): boolean {
  const authorityId = this.getOwnedAuthorityId(entity.id);
  if (!authorityId) return false;   // Nicht-Besitzer senden GAR NICHTS
  ...
}
```

**Folge:** Eigentümerschaft ist clientseitig entschieden und unveränderlich. Greift
Spieler B eine Kiste, die Spieler A platziert hat, sendet B nichts an den Server. Die
Kiste bewegt sich nur lokal bei B und springt beim nächsten `world_object_update` von
A an ihre alte Position zurück. Das ist kein Bug, den man debuggt, sondern eine
Eigenschaft, die man entscheiden muss.

### 1.3 Was der Server kann — und was nicht

`server/src/collision/CollisionAuthoritySystem.ts` ist ein **Validator**, kein
Simulator. **[V]**

| Vorhanden | Zeile | Bedeutung |
|---|---|---|
| `isPositionValid(pos, radius, frame?)` | 125 | Ist diese Position legal? |
| `raycast(origin, dir, maxDist)` | 148 | AABB-Raycast |
| `simulateProjectile(...)` | 160 | Gerade Projektion + Raycast |
| `upsertDynamicCollider(id, pos, halfExtents)` | 64 | Dynamische Kisten |
| `captureCollisionHistoryFrame(tick, ts)` | 108 | Frames für Determinismus |
| `getCombinedCollisionBoxes(frame?)` | 116 | Statisch + dynamisch |

**Nicht vorhanden:** Integration, Schwerkraft, Starrkörper, Geschwindigkeit,
Masse, Reibung, Kollisionsantwort, Schlafzustände. Der Server weiß, wo etwas
**ist** — nicht, wie es dorthin kam.

`server/src/actor/AuthoritativeActorRuntime.ts` ist ein echter Server-Actor-Runtime
mit `velocity`, `lifecycleState`, `motion: ActorMotionProfile`, `resolveGoal`,
`resolveMovement` und `broadcastWorldObjectPlacedOrUpdated`. **[V]** Das ist ein
Movierer mit Kollisionsauflösung und Replikation — kein Physik-Simulator.

---

## 2. Korrekturen am zugrunde liegenden Plan

### 2.1 `getActiveRuntimePlayerId()` liefert im MP **keine** Mock-ID

Der Plan sagt: *„`getActiveRuntimePlayerId()` liefert auf jedem Client eine lokale
Mock-ID statt der autoritativen Netzwerk-Session."*

**Falsch.** Die Methode liefert die MP-Player-ID, sobald eine Session verbunden ist,
und fällt nur im Offline-Fall auf `'local_freeplay_player'` zurück (bzw. `null`,
wenn nicht im Play-Modus). **[V]**

Das verschiebt das Problem: die **Identität ist korrekt**, das **Welt-Erzeugnis ist
clientseitig**. Man kann dem Director also nicht durch Umstellen der ID beikommen —
der Director baut die Frontier, und zwar lokal, für jeden Client eine eigene. Das ist
der zu lösende Fehler, und er ist größer als ein ID-Problem.

### 2.2 Es gibt keinen `ServerWorldObjectStore`

Der Plan nennt ihn als Säule. Er existiert nicht. **[V]**

`server/src/world/WorldObjects.ts` sind 116 Zeilen **reine Datenformung ohne jeden
Zustand**: `getWorldObjectHalfExtents`, `createWorldObjectFromRequest`,
`nextWorldObjectId`, plus Parser. Kein Store, kein `holderMap`, kein Tick.

Der einzige weltbezogene Zustand im Server ist
`CollisionAuthoritySystem.dynamicColliders: Map<string, CollisionBox>` — und
`CollisionBox` ist `{ id, position, halfExtents }`. **Kein `entityType`, kein
`renderData`, kein `velocity`.** Der Server kann eine Kiste also nicht einmal
*beschreiben*, geschweige denn replizieren.

Konsequenz für Phase 1: es geht nicht darum, „drei Kommandos hinzuzufügen". Es geht
darum, **dem Server überhaupt erst zu geben, was ein Welt-Objekt ist**. Der Store ist
der erste Baustein, nicht eine Randnotiz.

### 2.3 Der Actor-Runtime ist ein Singleton pro Profil

`server/src/session/tickRuntime.ts:42-55`: **[V]**

```ts
export function updateActorRuntimeForRound(
  actorRuntime: ActorRuntimeDriver,
  roundStatus: 'warmup' | 'active' | 'ended',
  profileId: string,      // ← EIN einziges Profil
  step: number,
): void
```

`ensureSingleton(profileId)` legt **einen** Actor an und `destroyActor(profileId)`
räumt **diesen einen** ab. Der Session-Tick fährt genau eine `profileId`.

Ein Frontier-Pack mit 50 Mobs ist damit **kein Konfigurations-, sondern ein
Architekturthema**: `AuthoritativeActorRuntime` braucht Mengen-Semantik (Instanzen
pro Profil, Spawn-Budget, Despawn), und der Tick-Treiber muss die Actor-Aktualisierung
über alle Profile iterieren statt über eine. Vor Phase 2 zu klären, sonst steht man in
Phase 2 vor einem Umbau, den der Plan nicht einplant.

### 2.4 Zwei konkurrierende World-Object-Kanäle

Der Plan führt `world_object_grab` / `world_object_move_intent` /
`world_object_release` ein. Es gibt bereits `sendWorldObjectPlace` / `Update` /
`Remove`. **[V]** Beide live zu lassen reproduziert exakt den Bug aus 1.2 — zwei
Schreiben auf dasselbe Objekt, von denen eines nichts gewinnt.

**Regel, die in Phase 1 fallen muss:** Für ein Objekt ist genau ein Schreiber
zuständig. Besitzt der Server es (Halter-Lock aktiv), ist der alte Client-Kanal für
dieses Objekt gesperrt. Diese Entscheidung gehört ins Protokoll, nicht ins
Tagesformular.

### 2.5 Unbestätigte Prämisse: SoA/Zero-Alloc im Frontier-Crowd

Der Plan behauptet, `FrontierCrowdSystem` sei SoA-basiert und allokationsfrei, und
leitet daraus ab, ein 50er-Pack koste serverseitig < 0,1 ms pro Tick. **[A]**

Nicht gelesen. Für die Server-Umsetzung ist die Aussage nicht belastbar, weil
`FrontierCrowdSystem` clientseitige Logik ist, die beim Portieren erst auf den Server
geschrieben werden muss — die Eigenschaften des Originals übertragen sich nicht auf
die Portierung. **Vor Phase 2 messen, nicht annehmen.** **[U]**

### 2.6 Was der Plan richtig trifft

Der **Halter-Lock ist exakt die richtige Antwort** auf das Eigentumsproblem aus 1.2 —
unabhängig davon formuliert. Ebenso richtig: Validator statt Simulator für den ersten
Durchgang, und die Trennung von „Server prüft" und „Client zeigt". Diese drei Punkte
des Plans sind unverändert übernehmen.

---

## 3. Zielarchitektur

```
                    [ AUTHORITATIVER SERVER ]
   ┌──────────────────────────────────────────────────────────┐
   │ Session-Tick (bestehend)                                  │
   │  ├── Player Movement  → resolveMovement → CollisionAuth   │
   │  ├── GameplayCommands  → equip / reload / shoot / ability │
   │  └── ActorRuntime      → [ERWEITERN: N Instanzen/Profil]  │
   ├──────────────────────────────────────────────────────────┤
   │ NEU: WorldObjectStore        NEU: FrontierPackRuntime     │
   │  - Map<id, WorldObjectState>   - Mob-Pool, SoA           │
   │  - Map<id, holderActorId>       - Aggro, Loot, AI         │
   │  - Ownership + Replikation     - 15–20 Hz                │
   └──────────────────────────────────────────────────────────┘
              ▲ intent (grab/move/release)      ▼ Snapshot 20 Hz
   ┌──────────┴───────────┐        ┌──────────┴───────────┐
   │      CLIENT 1        │        │      CLIENT 2        │
   │ Local player (auto)  │        │ Local player (auto)  │
   │ Remote proxies (int.)│        │ Remote proxies (int.)│
   │ Mobs: Empfang+Interp.│        │ Mobs: Empfang+Interp.│
   │ Props: Empfang+Interp.│       │ Props: Empfang+Interp.│
   │ Presentation/Viewmodel│       │ Presentation/Viewmodel│
   └──────────────────────┘        └──────────────────────┘
```

Die tragende Regel, die aus 2.4 folgt:

> **Ein Welt-Objekt hat genau einen Schreiber.** Entweder der Server (Halter aktiv
> oder servergeboren) oder der Client (platziert, unbeansprucht). Nie beide.

---

## 4. Säulen

### Säule A — Session-Identität (Kleinkram, aber Voraussetzung)

Der Director darf nicht ungeprüft `getActiveRuntimePlayerId()` verwenden, sondern muss
zwischen Offline- und MP-Betrieb unterscheiden und im MP-Betrieb Pfade benutzen, die
serverautoritativ sind. **[V]** Die Identität ist bereits korrekt; es geht um die
*Entscheidung*, nicht um den Wert.

Zusätzlich zu prüfen: **[U]**
- Wird die Frontier **einmal** oder **pro Client** gebaut? Das ist die kritische
  Frage für Phase 2 und der Grund, warum Phase 0 existiert.
- Funktioniert `INVENTORY_READY` mit einer MP-Player-ID, oder erwartet der
  Grid-Manager eine Offline-Player-ID?

### Säule B — Authoritative World Objects

Der Plan ist hier im Kern richtig. Reihenfolge:

1. **`WorldObjectStore` auf dem Server** (fehlt komplett, siehe 2.2).
   `Map<id, WorldObjectState>` mit `entityType`, `position`, `rotation`,
   `renderData`, `velocity`, `holderActorId`.
2. **Kommandos** `world_object_grab` / `world_object_move_intent` /
   `world_object_release` in `GameplayCommands.ts` — plus Union-Erweiterung und
   `mapLegacyGameplayAction`. **[V]** Union steht in `GameplayCommands.ts:8`.
3. **Halter-Lock** mit Reichweitenprüfung (8 m beim Greifen, 12 m beim Halten).
4. **Move-Validierung** pro Intent: legitimer Halter → Distanz ≤ 12 m →
   Delta ≤ `maxSpeed * dt` → `isPositionValid(targetPos, radius)`.
   **[V]** Der letzte Schritt ist der einzige, der schon existiert.
5. **Replikation** über den vorhandenen
   `broadcastWorldObjectPlacedOrUpdated`-Pfad des Actor-Hosts. **[V]** Ob eine
   Session die Host-Methoden tatsächlich verdrahtet, ist **[U]**.
6. **Client:** bei aktivem Halter-Lock nicht mehr `entity.setPosition()`; stattdessen
   Intent senden und die replizierte Transform rendern, mit lokaler Vorschau für den
   Halter.

**Was Säule B ausdrücklich nicht liefert:** Momentum, Werfen mit Geschwindigkeit,
Stapeln, Liegen, Reibung. Ein Validator sagt „diese Position ist erlaubt", nicht
„so fühlt sich das an". Für ein Gefühl braucht es einen Simulator — Phase 5, eigenes
Vorhaben.

### Säule C — Server-Souveränität über Frontier-Packs

1. `AuthoritativeActorRuntime` von Singleton- auf Mengen-Semantik umstellen
   (siehe 2.3). **Das ist die Vorbedingung und bisher nicht eingeplant.**
2. `FrontierPackRuntime` im Server portieren — **nicht** den Client-Code teilen,
   sondern neu schreiben. Geteilte Module zwischen Client und Server sind in diesem
   Repo die Regel (`@shared/contracts` ist der einzige geteilte Bereich).
3. Snapshot: ID, Position, Yaw, State-Bitmask, HP. Client interpoliert bei 60 Hz.
4. Aggro und Schaden serverseitig. Der Client sendet `player_fire_intent`; der Server
   prüft gegen **seine** Collider, zieht HP ab, triggert das Ripple und broadcastet
   den Hit. **[V]** `validateHitscan` existiert bereits serverseitig und ist die
   richtige Stelle dafür.

### Säule D — Wirtschaft, Loot, Progression

1. Drop-Tabelle serverseitig. Item-Drops als WorldObject mit `pickupCooldown`.
2. `item_pickup_intent` → Server validiert Reichweite und Cooldown, schreibt ins
   Server-Inventar.
3. `AureliaEconomyService` wird zum **Read-Only-Spiegel** des Server-Kontos.
4. **Schmiedpfad (+1..+12):** Die gesamte Rechenlogik liegt heute im Client
   (`FrontierAlchemySystem`). Für MP muss mindestens der *Rollenwurf* serverseitig
   erfolgen, sonst ist die Erfolgsquote sichtbar manipulierbar. **[V]**
   `attemptPlus` ist eine pure Funktion über einen Metadata-Beutel und damit
   servertauglich — aber die Metadaten müssen dorthin, und das Grid trägt sie heute
   nicht über die Leitung. **[V]**

---

## 5. Roadmap

Die Reihenfolge weicht bewusst vom Plan ab: **Phase 0 ist nicht formal, sie ist
tragend.** Ohne die Antwort „spawnt die Frontier einmal oder pro Client" ist Phase 2
 theorisch nicht fundiert.

### Phase 0 — Diagnose (halber Tag, kein Produktivcode)

Lokalen Server starten, zwei Clients connecten, Aurelia betreten. Protokollieren:

- [ ] Wird die Frontier **einmal** oder pro Client gebaut?
- [ ] Sehen die Spieler dieselben Mobs, Eliten, Loot-Drops?
- [ ] Funktioniert `INVENTORY_READY` mit MP-Player-ID?
- [ ] Was meldet `getActiveRuntimePlayerId()` je Client, und wann genau?
- [ ] Funktionieren Remote-Player-Entities überhaupt in Aurelia?
- [ ] Wie verhält sich `AureliaEconomyService` bei zwei Spielern?

**Ergebnis:** eine echte Aufgabenliste statt einer geschätzten. Alles Weitere hängt
daran.

### Phase 1 — WorldObjectStore + Halter-Lock (2–3 Tage)

Reihenfolge innerhalb der Phase zwingend: Store **vor** Kommandos. Ohne Store hat der
Server keine Objektbeschreibung und kann nichts replizieren.

- `server/src/world/WorldObjectStore.ts`: Zustand + Besitz
- Kommandos in `GameplayCommands.ts`
- Reichweiten- und Delta-Klemmen
- Replikation über den Actor-Host-Pfad
- Client: Intent statt Direktschreiben

**Abnahme:** Zwei Clients. Spieler 1 greift eine Kiste und bewegt sie. Spieler 2 sieht
die Bewegung live und flüssig, nicht ruckelnd und nicht springend.

### Phase 2 — ActorRuntime auf Mengen umstellen (2–3 Tage)

Singleton → Instanzen. Tick-Treiber über alle Profile. Danach: **erst ein** Mob-Profil
serverautoritativ, bevor der Port begonnen wird. Wenn ein einzelner serverautoritativer
Mob nicht sauber repliziert, ist die Phasenreihenfolge falsch.

### Phase 3 — Frontier-PackRuntime (4–6 Tage)

Der größte Brocken. Pack-AI, Aggro, Loot, Elite-Modifier, Todes-Events. Erst
lokaler Test mit zwei Clients im selben Prozess, dann Netz.

### Phase 4 — Wirtschaft und Schmiedpfad (2–3 Tage)

Drop-Tabelle serverautoritativ, Gold als Spiegel, Plus-Rollen serverseitig. Setzt
voraus, dass das Inventar-Grid eine Serverquelle hat — das ist eine eigene
Voraussetzung und keine Nebensache.

---

## 6. Risiken, offen benannt

| Risiko | Wirkung | Frühwarnzeichen |
|---|---|---|
| Frontier spawnt pro Client | Phase 2 gescheitert | Phase 0 Punkt 1 |
| Snapshot-Bandbreite bei 50 Mobs × 2+ Clients | Spielerzahl begrenzt | Phase 3, erste Messung |
| Grid ohne Serverquelle | Phasen 3+4 blockiert | Phase 0 Punkt 3 |
| Client-Code wird „geteilt“ statt portiert | Kopplung, die MP verhindert | Code-Review |
| `SnapshotBroadcast` und `forceFull` | **[U]** nicht geprüft, siehe Gedächtnis `skala.empfohlene_reihenfolge` | vor Phase 3 |
| Determinismus der Crowd-Berechnung | Divergenz zwischen Clients | Phase 2 |

---

## 7. Was in diesem Dokument bewusst offen ist

- **Snapshot-Frequenz und Delta-Kodierung.** Ich habe `SnapshotBroadcast.ts` nicht
  gelesen. Die 20-Hz-Annahme stammt aus dem Plan. **[U]**
- **Ob der Session-Layer die `AuthoritativeActorRuntimeHost`-Methoden tatsächlich
  verdrahtet.** Gelesen ist nur das Interface, nicht die Implementierung. **[U]**
- **Bandbreite und Tick-Kosten** für 50 Mobs. Ungemessen. **[U]**
- **Die SoA/Zero-Alloc-Behauptung** zu `FrontierCrowdSystem`. **[A]**

Diese vier Punkte vor Phase 2 klären. Sie sind billig zu prüfen und teuer, sie zu
übersehen.

---

## 8. Verwandte Stellen

| Thema | Ort |
|---|---|
| Client-Authorität World Objects | `client/src/2-systems/gameplay/game/WorldObjectAuthorityService.ts` |
| Server-Validator | `server/src/collision/CollisionAuthoritySystem.ts` |
| Server-Actor-Runtime | `server/src/actor/AuthoritativeActorRuntime.ts` |
| Kommando-Dispatch | `server/src/gameplay/GameplayCommands.ts` |
| Session-Tick | `server/src/session/tickRuntime.ts` |
| Frontier-Director (client) | `client/src/4-runtime/ui/AureliaFrontierRuntimeDirector.ts` |
| Schmiedlogik (client) | `client/src/2-systems/gameplay/systems/frontier/FrontierAlchemySystem.ts` |
| Grid-Inventar (client) | `client/src/2-systems/gameplay/systems/inventory/InventoryGridManager.ts` |
| Engine-Invariante Kamera/Scene | Gedächtnis `architektur.kamera-nicht-in-scene` |
