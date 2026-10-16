# DAS CARMACK-LEVEL: Hardware-Exorzismus & V8-Manipulation

## 1. Monomorphic Call-Sites & Hidden-Class Protection
Der V8-JIT-Compiler optimiert Methodenaufrufe nur dann zu direktem Maschinencode (Inlining), wenn die übergebenen Datenstrukturen exakt dieselbe interne Speicherform (Hidden Class / Map) besitzen.

- **Die Sünde:** Einer Entity-Funktion mal { id: 1, hp: 100 } und mal { id: 2, hp: 100, shield: 50 } übergeben. Das führt zur polymorphen/megamorphen Call-Site → V8 deoptimiert via Bailout zurück zu lahm interpretierter Bytecode-Ausführung.
- **Das Gesetz:** Jede System-Funktion empfängt nur primitive Pointer (Offsets) in feste TypedArrays. Keine dynamischen Objekte. Niemals.

## 2. SMI-Purity (Small Integer Register Allocation)
JavaScript besitzt per Spezifikation nur 64-Bit-Floats (number). V8 trickst und speichert Integern bis 31 Bit direkt in den CPU-Registern als SMI (Small Integer) – ohne Speicherpointer.

- **Die Sünde:** Ein Entity-Index oder Bit-Flag überschreitet 2^31-1 (z. B. durch falsche 32-Bit-Unsigned-Operationen >>> 0). V8 boxt den Wert sofort in eine HeapNumber. Folge: Unbemerkte Allokationen im Nanosekundentakt, L1-Cache-Misses.
- **Das Gesetz:** Halte Entity-IDs und Ticks strikt im 31-Bit-Signed-Bereich. Bit-Shifts maximal bis 1 << 30.

## 3. False-Sharing-Befreiung via 64-Byte Cache-Line Alignment
CPUs lesen RAM niemals byteweise, sondern immer in 64-Byte-Cache-Lines.

- **Die Sünde:** Worker 1 (Physik) schreibt auf Index 0 eines SharedArrayBuffers, Worker 2 (Audio) liest zeitgleich Index 1. Beide Werte teilen sich dieselbe physische 64-Byte-Linie. Die CPU-Kerne invalidieren sich gegenseitig im GHz-Takt den L1/L2-Cache (False Sharing). Deine Multi-Thread-Performance bricht um bis zu 80 % ein.
- **Das Gesetz:** Jeder geteilte Kontrollzeiger (Atomics, Mutexe, Ring-Buffer-Heads) wird mit Dummy-Bytes künstlich auf 64 Bytes aufgeblasen (Padding), um eine exklusive Cache-Line auf dem Prozessorchip zu beanspruchen.

## 4. GPU-Driven Indirect Multi-Draw (Der CPU-Draw-Call = 0)
Traditionelles Rendering: Die CPU sagt für jedes Mesh: „Setze Pipeline, binde Buffer, zeichne N Vertices“. Das erzeugt gigantischen Treiber-Overhead.

- **Das Gesetz:** Die CPU übergibt exakt einen Befehl pro Frame: passEncoder.drawIndexedIndirect(argumentBuffer, 0).
- Ein WebGPU-Compute-Shader testet die Bounding-Spheres von 100.000 Objekten gegen das Frustum, bestimmt die LOD-Stufen und schreibt die Draw-Parameter (Index-Count, Instance-Count) direkt im VRAM in den argumentBuffer. Die CPU weiß nicht einmal, wie viele Objekte auf dem Bildschirm gerendert werden.

## 5. Triple-Buffered Staging Rings (PCIe-Saturierung)
device.queue.writeBuffer() blockiert oder stottert, wenn die GPU zur selben Zeit aus diesem Buffer liest.

- **Das Gesetz:** Baue einen zirkulären Staging-Buffer-Ring (3 Stufen):
  - Frame N: GPU rendert aus Buffer A.
  - Frame N+1: DMA-Controller transferiert Daten aus Buffer B.
  - Frame N+2: CPU/Worker schreibt bereits Positionsdaten in Buffer C via mapAsync().
  - Null Pipeline-Stalls. Der PCIe-Bus läuft permanent unter Volllast ohne Latenz-Spikes.

## 6. Symplektische Integratoren statt Euler-Schrott
Wer pos += vel * dt (Explizites Euler-Verfahren) für Orbital-Trajektorien, Bouncing-Loot oder elastische Karawanen-Seile nutzt, akkumuliert Rundungsfehler. Das System gewinnt magisch Energie: Planeten fliegen aus der Umlaufbahn, Seile explodieren in den Orbit.

- **Das Gesetz:** Nutze Verlet-Integration oder Velocity-Verlet (Leapfrog):
  \vec{x}_{t+\Delta t} = 2\vec{x}_t - \vec{x}_{t-\Delta t} + \vec{a}_t \Delta t^2
  Konjugierte Phasenraum-Volumina bleiben erhalten. Die Energie des Systems ist über Milliarden Ticks stabil – ohne zusätzliche Korrektur-Hacks.

## 7. Linear Frame-Scratchpad (Arena Allocator)
Der V8-Garbage-Collector ist dein Todesurteil. Ein einziger Garbage-Collection-Stall (5ms) zerreißt das 120-FPS-Budget (8.33ms).

- **Das Gesetz:** Allokiere beim Booten einen einzigen ArrayBuffer von 64 MB.
- Braucht ein Algorithmus (z. B. Flow-Field-Generierung) Zwischenspeicher, rückt ein Pointer offset += size vor (Bump Allocation). Am Frame-Ende wird offset = 0 gesetzt. Es gibt kein delete, kein ree, und der Garbage Collector wird niemals geweckt.

## 8. WebAssembly SIMD-128 Pipelining
Sobald Fixed-Point Q16.16 Mathematik oder Ray-AABB-Schnittmengen im CPU-Worker berechnet werden, limitiert die skalare Natur von JavaScript.

- **Das Gesetz:** Binde WASM-Module ein, die mit Clang/Rust/Zig kompiliert wurden und explizit 128-Bit SIMD-Register (128) nutzen.
- Verarbeite 4 Floats / 4 Q16.16-Fixed-Point-Werte mit einer einzigen CPU-Instruktion (32x4.add, i32x4.mul). Das vervierfacht den Berechnungsdurchsatz deiner Worker-Physik pro Takt.

## 9. Forsyth Vertex-Cache Post-Transform Optimization
GPUs rendern Vertices nicht isoliert; sie besitzen einen winzigen Cache (typischerweise 16–32 Einträge) für bereits transformierte Vertices. Wer Dreiecke in naiver Blender-Export-Reihenfolge streamt, rechnet Vertices mehrfach durch.

- **Das Gesetz:** Die Build-Pipeline sortiert die Dreiecks-Indizes der Meshes offline nach dem Forsyth-Algorithmus.
- Die Cache-Miss-Rate pro Dreieck fällt von durchschnittlich 1.5 auf unter 0.6. Das Mesh rendert bis zu dreimal schneller auf demselben Grafikchip – ohne ein einziges Polygon zu reduzieren.

## 10. Content-Addressed Procedural Synthesis (SDF statt 100 GB Assets)
Der finale Schritt weg von Standard-Engines: Daten sind keine Dateien, Daten sind Formeln.

- **Das Gesetz:** Terrain-Geometrie, Burgmauern und Dungeons werden nicht als Meshes über das Netzwerk gestreamt.
- Der Server übermittelt nur einen kryptografischen 32-Bit-Seed und Transformations-Operatoren (Domain Operations). Die GPU berechnet Felsen, Kanten und Höhlen zur Laufzeit über Raymarched Signed Distance Fields (SDF) oder Marching Cubes im Compute-Shader. Ein Level von der Größe Diablos belegt unter 10 Kilobyte Netzwerktransfer.

## Die Carmack-Formel für heute Abend
Vergiss: Klassen, Dreiecke manuell zeichnen, Math.random(), JSON, Garbage Collector.
Etabliere: Fixed-Buffer, Bit-Operationen, SIMD, Indirect Draws, deterministische Mathe.

Druck es dir aus. Speicher es dir ab. Wenn du an den Schreibtisch gehst, gilt nur noch dieser Standard. Keine Ausreden mehr. Bau die erste Zeile.
