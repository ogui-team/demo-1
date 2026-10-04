# Minecraft Slice — Voxel-Placement- & Crafting-Prototyp

Ein selbständiger Sandbox-Modus: Blockwelt, abbauen/platzieren, Inventar, Crafting,
Tool-Stufen. Gedacht als **Referenzimplementierung** für die Voxel-Mechaniken, die
in die Aurelia-Welt wandern sollen — nicht als Feature, das man am Stück übernimmt.

## Starten

| Weg | Wie |
|---|---|
| Menü | Hauptmenü → `HOST MATCH / SOLO` → `Minecraft Slice` |
| URL | `?slice=minecraft` |
| Konsole | `__minecraftSlice()` bzw. `__minecraftSliceOff()` |

In einer laufenden Play-Session wird die Slice **nach** dem Freeplay-Launch
installiert (die Launch-Sequenz baut die Szene neu auf; vorher installierte Meshes
landen in einer Szene, die gleich geleert wird).

Steuerung: `WASD` laufen, `Space` springen, `Shift` sprinten, `LMB` abbauen,
`RMB` platzieren, `◀ ▶` Block im Spawner wechseln, `E` Crafting-Panel.
Diagnose: `__minecraftSlice().getDiagnostics()`.

## Module — und was davon portierbar ist

Die Ordner sind bewusst so geschnitten, dass die unteren Zeilen **keinen** Import
aus `THREE`, dem Kernel oder dem Render-Pipeline haben. Das ist die Portierungs-
grenze: alles darunter lässt sich 1:1 in die Aurelia-Welt heben, alles darüber ist
UI und muss neu geschrieben werden.

| Datei | Importiert Engine? | Zweck |
|---|---|---|
| `VoxelBlocks.ts` | nein | Blockpalette, `solid`/`opaque` getrennt |
| `VoxelWorld.ts` | nein | Chunk-Speicher, Terrain-Gen, DDA-Raycast, AABB-Query, sichere Standplätze |
| `VoxelMesher.ts` | nein | Chunk-Meshing als reine Typed-Arrays |
| `VoxelBodyPhysics.ts` | nein | AABB-Sweep, Sub-Steps, Step-Up, Schwimmen |
| `VoxelItems.ts` | nein | Item-Registry, Tool-Tiers, Mining-Anforderungen pro Block |
| `VoxelCrafting.ts` | nein | Shaped/Shapeless-Rezepte, Grid-Matching |
| `VoxelInventory.ts` | nein | Stack-Inventar, Drops, Break-Zeiten, Platzieren-Mapping |
| `VoxelMob.ts` | ja (THREE) | Blockige Mobs auf `VoxelBodyPhysics` |
| `VoxelWorldRenderer.ts` | ja (THREE) | einziger Meshing→GPU-Adapter |
| `MinecraftSliceRuntime.ts` | ja (viel) | Input, HUD, Craft-Panel, Engine-Tick, Kamera-Übernahme |

Reine Logik ist in `test/client/minecraft-slice/VoxelSlice.test.ts` getestet
(Terrain-Determinismus, Raycast-Distanzen, Face-Culling, Pit/Step-Up/Tunneling).

## Portieren nach Aurelia

1. **Kein Chunk-Speicher nötig.** `VoxelWorld` ist ein Grid aus 16³-Blöcken. Wenn
   Aurelia eine bestehende Welt-Geometrie hat, ist der World-Typ eine
   Schnittstelle: `getBlock`, `setBlock`, `isSolidAt`, `raycast` — mehr brauchen
   `VoxelMesher`, `VoxelBodyPhysics` und das Crafting nicht.
2. **Physische Entity-Movement?** `VoxelBodyPhysics` löst in einem eigenen Loop auf.
   Wenn Aurelia ECS-Character hat, ist der Port eine Adapter-Funktion: Sweep →
   `physics.move(...)` und die Achsen-Auflösung fallen weg. Das Mapping
   `BodyPhysicsConfig` steht in `VoxelBodyPhysics.ts` (ein Objekt, sechs Zahlen).
3. **Inventar nicht doppeln.** Die Slice hat bewusst ihr eigenes
   (`VoxelInventory`, `hotbarSize: 0`). Der Engine-Grid ist multiplayer-synct und
   hat einen eigenen Item-Katalog — die Slice-Stacks dürfen nicht dorthin. Für
   Aurelia: entweder `VoxelInventory` als Client-Cache über dem Server-Grid, oder
   `VoxelCrafting` gegen den Server laufen lassen (der Matcher ist rein, gleicht
   also genauso server-side).
4. **Drop-Tabelle ist eine Funktion.** `rollBlockDrop()` in `VoxelInventory.ts`
   vergibt Coal/Iron/Diamond pro Block. Aurelia hat Erze — dort ist das die
   Stelle, an der die Erze hereinkommen.
5. **Kein Ofen.** Es gibt kein Smelting; die Tool-Stufen laufen über
   `BLOCK_MINING` in `VoxelItems.ts` (Zeit + benötigtes Werkzeug + Tier). Der
   nächste ehrliche Schritt ist ein Ofen, kein weiteres Rezept.

## Was bewusst fehlt

- **Kein zweiter Hotbar.** Der Slice hat ein *einzelnes* Werkzeug-Slot
  (Block Spawner, vergleichbar der Physgun), Blöcke wechseln die Pfeiltasten. Die
  Engine-Toolbar bleibt der einzige Balken auf dem Schirm.
- **Kein GameModeSystem-Modus.** Der Start läuft über den Freeplay-Pfad, damit
  State-Transition, Pointer-Lock und HUD nicht doppelt gebaut werden. `game.mode`
  bleibt deshalb `freeplay`.
- **Keine Engine-Gegner im Grid.** Die Frontier-Mobs laufen auf ihrem eigenen
  Navmesh-Annahmen; die Slice-Mobs (`VoxelMob.ts`) sind absichtlich separat.
- **Kein Multiplayer, kein Persistence.** `VoxelInventory.serialize()` ist der
  Hook dafür, wird aber nicht gerufen.

## Aurelia-Port — gebaut, aber **nicht aktiviert**

Der Kollege wollte Voxel-Placement und Crafting **in der Aurelia-Welt**. Das ist
`client/src/games/aurelia_voxel/`, im Director verdrahtet — hinter
`AureliaFrontierRuntimeDirector.VOXEL_ENABLED = false`.

| Datei | Aufgabe |
|---|---|
| `AureliaVoxelLayer.ts` | Sparse Block-Struktur über Aurelia-Terrain, DDA-Targeting, Collider, Instancing |
| `AureliaVoxelTool.ts` | Werkzeug-Slot, Craft-Panel, Item-Bridge, HUD |
| `AureliaVoxelItems.ts` | Item-Id-Bridge (`voxel_`-Namespace) |

**Warum aus:** Im Frontier fehlen zwei tragende Teile, beide getestet und beide
sichtbar kaputt:

1. **Kollision.** `upsertDynamicCollider` registriert eine Box bei der
   Collision-Authority — das Entity-/Movement-Pfad-Modell respektiert sie, der
   Movement des lokalen Spielers nicht. Eine gebaute Wand ist damit eine
   Dekoration, durch die man durchläuft. Echtes Kollidieren braucht einen
   Body-Solver für den Spieler (`createBodyPhysics()`) und die Entscheidung, wer
   die Spielerposition besitzt.
2. **Navmesh.** `PathfindingSystem` baut ein 2-m-Grid einmal beim Start. Ein
   gesetzter Block schreibt nicht hinein — Mobs laufen durch Wände, und schlimmer:
   Grid und Welt sagen jetzt Verschiedenes.

Einen Builder zu liefern, dessen Blöcke man durchlaufen kann und die Mobs
ignorieren, ist schlimmer als keiner. Die Module, ihre Tests und die Verdrahtung
bleiben; `VOXEL_ENABLED = true` ist die ganze Änderung, wenn die Kollisionsfrage
geklärt ist.

**Die Mechanik selbst funktioniert** — Blöcke setzen, ein Draw-Call pro
Blocktyp, Item-Bridge in das echte Inventar, Crafting über `VoxelCrafting`. Und
Mining/Building sind im Minecraft-Slice voll da; dort ist die Welt Gitter und
Gitter und beides stimmt.

**Die entscheidende Erkenntnis:** Aurelia-Terrain ist eine *Funktion*, keine Daten:

```ts
getAureliaTerrainHeight(x, z): number      // keine Heightmap, keine Chunks
```

`VoxelWorld` konnte das nicht direkt umschließen — dessen Mesher läuft über ein
festes 16×48×16-Gitter (12 288 `getBlock`-Aufrufe pro Chunk), und eine
1024-m-Welt bräuchte 4096 solcher Chunks. Die Schicht trennt deshalb:

- **Terrain** kommt aus Aurelia, abgefragt über `TerrainHeightProvider.getHeightAt`
  — dieselbe kanonische Query, die auch Movement und Placement benutzen.
- **Strukturen** sind unsere: eine sparse Map, nur was der Spieler gebaut hat.

Steuerung, falls aktiviert: **RMB** bauen, **X** (halten) abbauen, **◀ ▶** Block
wechseln, **E** Crafting. Linke Maustaxe bleibt das Gewehr.

## Zwei Fallstricke, die beim Portieren Zeit sparen

- **Kamera nie cachen.** Ein Launch macht `disposeCamera()` + `initCamera()`. Eine
  einmal geholte Kamera nimmt weiter Schreibvorgänge an und wird trotzdem nicht
  gerendert — der Spieler bleibt exakt auf dem Flat-Map-Spawn stehen. Deshalb
  löst `MinecraftSliceRuntime` Kamera *und* Szene pro Frame neu auf.
- **Ein Fehler im Frame killt sonst das System.** `EngineController._safeUpdate`
  ruft bei einer einzigen Exception `disableSystem(name)` auf. Deshalb fängt der
  Engine-Shim ab, loggt einmal und läuft weiter.
