# Voice Chat mit Proximity — Machbarkeit, Architektur, Work Orders

**Stand:** 2026-10-28 · **Befund:** null Zeilen WebRTC im Repo
(`RTCPeerConnection|getUserMedia|MediaStream` = 0 Treffer) → Greenfield, ABER
der teure Teil (Positional-Audio-Integration) steht schon fertig.

---

## 0. Antwort auf "zu kostspielig?" — Nein, mit Zahlen

| | **P2P-Mesh (Empfehlung)** | SFU (mediasoup/LiveKit) |
|---|---|---|
| Medien-Flow | direkt P2P zwischen Clients | über Server geroutet |
| **Server-Kosten** | **~0** — nur winzige Signaling-JSONs über den bestehenden WS | volle Relay-Bandbreite pro Match |
| Client-Bandbreite | Opus mono ~32 kbps × (Peers−1); 8 Spieler ≈ 224 kbps up | ~32 kbps konstant |
| Client-CPU | Encode 1 + Decode n−1 Streams ≈ 5–10 % eines Cores (8 Spieler) | weniger Client, mehr Server |
| Grenze | **bis ~8–10 Spieler** | nötig ab ~10+ |

Opus ist der native WebRTC-Codec (alle Browser), Latenz typisch 30–80 ms.
Mesh ist für Match-Größen unter ~10 die richtige Wahl; SFU-Infrastruktur —
das eigentliche Kostenzenario in jedem Voice-Projekt — sparen wir komplett.

**Die eine Voraussetzung, die vorher geklärt werden muss:** WebRTC braucht
einen Secure Context. `localhost` läuft sofort; der **Production-Deploy muss
HTTPS sein**, sonst gibts kein Mic. (Wenn das Deploy aktuell HTTP ausliefert,
ist das der erste Punkt auf der Liste — vor jeder Codezeile.)

**Warum es bei uns billig wird:** Der `AudioEngine` macht Positional-Audio
bereits für Gegner-Sounds: Panner pro Quelle, Distanz-Attenuation, Fog-Range,
Category-Gains, Voice-Budgets, Convolver-Reverb. Proximity Voice = ein
`PannerNode`, der an der Remote-Entity hängt statt an einem Sample. Dazu:

- **`AudioUnlock`** ist der fertige User-Gesture-Gate für den Mic-Prompt.
- **`KeybindingStore`** (`client/src/0-foundation/foundation/KeybindingStore.ts`,
  die Welle vom 2026-10-14) liefert PTT-Taste und Settings-Eintrag gratis.
- **`AudioDucking`** duckt Game-Audio, sobald jemand spricht.
- **Das Signaling** läuft über den bestehenden WS: die
  Message-Unions sind `ClientToServerMessage`
  (`packages/shared-contracts/src/network/commands.ts:170`) und
  `ServerToClientMessage` (`.../network/events.ts:137`), Server-Switch und
  Rate-Limits in `server/src/index.ts` (RateLimitKey L93, Relay-Muster
  `relayLobbyWorldObject` L879).

### Ehrliche Aufwandsschätzung (geschätzt, nicht gemessen)

| Phase | Inhalt | Aufwand |
|---|---|---|
| WO-1 | Signaling + einen Remote-Stream hörbar (2D) | ~1 Tag |
| WO-2 | Panner pro Entity = **Proximity**, Voice-Bus | 1–2 Tage |
| WO-3 | PTT, Mute, Settings, Ducking, Disposal-Audit | ~1 Tag |

---

## 1. Architektur

```
┌─ Signaling (JSON über bestehender WS, ~0 Bytes Medien) ─────────────┐
│ Client A ── VOICE_SIGNAL {kind: offer|answer|candidate, to, from} ─►│
│            Server relayt ungeprüft-inhaltlich an `to` (nur Adress-  │
│            Prüfung: kein Self-Send, kein Fremd-Player)              │
└─────────────────────────────────────────────────────────────────────┘
┌─ Medien (P2P, Opus 32 kbps mono, STUN; TURN später optional) ───────┐
│ RTCPeerConnection pro Remote-Player                                │
│   remote MediaStream ─► createMediaStreamSource                    │
│              ─► GainNode (pro Peer, Mute/Volume)                   │
│              ─► PannerNode (Position = Remote-Entity-Weltposition, │
│                             pro Frame aktualisiert)                │
│              ─► voiceBus GainNode ─► Master (Settings-Volume)      │
└─────────────────────────────────────────────────────────────────────┘
```

**Designentscheidungen (und warum):**

1. **Voice läuft NICHT durch das One-Shot-Voice-Budget** (`VOICE_POLICY`).
   Das Budget schützt `playAt`-One-Shots; permanente MediaStream-Sources sind
   ein anderer Lifecycle — durch das Budget würden Teammates still wegge-
   dropped (Priority-Spielerei: Weapon 70 vs Voice 90 kämpft um denselben
   Platz). Eigener `voiceBus`-Pfad, eigene Settings-Volume.
2. **Proximity = Position, nicht Lautstärke-Logik.** Der Panner bekommt die
   Remote-Entity-Position wie jeder andere Entity-Sound auch; Distanz-Modell
   und `maxDistance` spiegeln die Kategorie-Defaults (Fußstep-artige Range
   ist die richtige Referenz für Sprache).
3. **Determinismus (§5): Voice ist reine Presentation.** Kein
   Simulations-Modul darf je einen Voice-Stream lesen — keine sprachgesteuerte
   Game-Logik. Signal-Nachrichten werden vom Server nur gerelayt, nichts
   autoritatives darauf verdrahtet.
4. **Mic-Gate = `AudioUnlock`.** `getUserMedia({audio: {echoCancellation:
   true, noiseSuppression: true, autoGainControl: true}})` erst nach dem
   bestehenden User-Gesture-Gate — der Browser-AEC liefert Echo-Unterdrückung
   gratis; `AudioDucking` kommt obendrauf.

---

## 2. Work Orders (§12-Format, paste-ready für Coding-Agenten)

### WO-1 — Signaling + ersten Remote-Stream hörbar machen

```
VOICE CHAT WO-1 — signaling + hear one teammate (2D, non-positional)

Target:   Two clients in one session can hear each other's microphones
          (non-positional is fine at this stage). Media P2P, signaling over
          the existing WS.

In-Scope Whitelist:
  - packages/shared-contracts/src/network/commands.ts  (ClientToServerMessage: +'VOICE_SIGNAL')
  - packages/shared-contracts/src/network/events.ts    (ServerToClientMessage: +'VOICE_SIGNAL')
  - server/src/index.ts   (rate rule for 'VOICE_SIGNAL' in RATE_LIMIT_RULES L257 +
                           RateLimitKey union L93 + relay case, modelled on
                           relayLobbyWorldObject L879; switch ~L1483)
  - client/src/3-network/network/MultiplayerClient.ts (sendVoiceSignal() via
                           _send L3351 + typed event entry like L569)
  - NEW client/src/2-systems/gameplay/systems/voice/VoiceChatSystem.ts (ports only)
  - client/src/4-runtime/runtime/bootstrapClientRuntime.ts (wiring, the
                           mpClient.on(...) pattern at L3266)
  NOTHING else. No AudioEngine edits, no settings UI, no positional audio.

Traps & Guardrails:
  - LAYER LAW: 2-systems may NOT import 3-network. VoiceChatSystem takes
    injected ports { sendSignal, onSignal, getLocalStream } — the 4-runtime
    bootstrap owns the MultiplayerClient connection, exactly like the
    waypoint_discovered wiring.
  - SHARED-CONTRACTS IS LEAD-ONLY (AGENTS.md §9): in a multi-agent wave this
    slice is requested from the lead, not edited by a worker.
  - RATE LIMIT ICE BURSTS: one peer connection emits many candidate messages
    in a burst. A 'VOICE_SIGNAL' rule must be generous (e.g. 120 msg / 1000 ms)
    — putting voice on the DEFAULT bucket would strangle ICE and read as
    "voice sometimes never connects". State the chosen numbers in the report.
  - RELAY HYGIENE: forward ONLY to the addressed player, never echo to the
    sender, never broadcast; drop malformed JSON with a warn (no throw), and
    never trust payload fields beyond routing (no authority on this path).
  - DISPOSAL (§5): session end / disconnect => every RTCPeerConnection.close(),
    every MediaStreamTrack.stop(), every listener off. A leaked track leaves
    the browser mic indicator ON — visible leak, unacceptable.
  - Presentation only: nothing from the voice path may be imported by
    simulation modules.

Deterministic Acceptance Test:
  - npx vitest run --config test/vitest.config.ts test/network/VoiceChat.signal.test.ts
    with a fake RTCPeerConnection + fake getUserMedia (precedent:
    test/gameplay/AudioVoiceBudget.test.ts fakes AudioContext):
      1. offer -> answer completes the handshake state machine;
      2. remote stream event -> source node + gain created (assert via fake
         AudioContext node counters);
      3. shutdown() -> pc.close() AND every track.stop() called (spy counts);
      4. malformed signal JSON -> warn, no throw, state unchanged;
      5. server unit: relay reaches ONLY the target socket; self-send is
         dropped; a 50-candidate burst under the rule passes, over the rule
         returns RATE_LIMITED (mutation: remove the rule => test 5 fails).
  - npm run type-check clean.
  - Manual evidence: two browser tabs, both say "voice: connected", speech
    audible (log line + screenshot in the report).
```

### WO-2 — Proximity: Panner an die Remote-Entity-Positionen

```
VOICE CHAT WO-2 — proximity positioning + voice bus

Target:   A remote player's voice is positional: audible only within range,
          attenuated with distance, panned by direction. Walk 30 m away and
          the teammate gets quiet; turn around and it moves behind you.

In-Scope Whitelist:
  - client/src/2-systems/gameplay/systems/voice/VoiceChatSystem.ts
    (per-peer GainNode -> PannerNode -> new 'voiceBus' GainNode; position
     update from the entity manager each frame; range/rolloff mirroring the
     footstep-category defaults)
  - client/src/2-systems/gameplay/systems/audio/AudioEngine.ts — ONLY if a
    small seam is genuinely needed (e.g. exposing the master/voice bus
    destination). No changes to VOICE_POLICY, no budget for voice.
  - Settings plumbing deferred to WO-3.

Traps & Guardrails:
  - NOT the one-shot voice budget — persistent streams have their own
    lifecycle (see plan §1.1). Do not add 'voice' to VOICE_POLICY.
  - RENDER vs WORLD space (AGENTS.md §4b): entity positions are world space;
    if the panner is parented under shifted geometry it must not double-apply
    the origin shift. Keep the panner in the AudioEngine's own graph, fed
    with WORLD coordinates — state in the report which space each value is.
  - A remote player who is NOT in the entity manager (spectator, loading)
    => park the voice at max distance or mute, never at (0,0,0) (the
    origin-as-answer bug shape).
  - Every per-frame read must be a cheap getter — no allocation per frame
    (validate:zero-allocation gate scans systems).

Deterministic Acceptance Test:
  - npx vitest run --config test/vitest.config.ts test/network/VoiceChat.proximity.test.ts
      1. fake entity at 5 m vs 50 m => panner distance params produce the
         expected gain ordering (or assert distanceModel/maxDistance config);
      2. entity position change => panner position follows within one frame
         (mutation: remove the position update => both cases fail);
      3. missing entity => voice muted / parked, NOT placed at world origin.
  - npm run type-check + npm run validate:architecture clean.
  - Manual: walk-away test and turn-around pan, logged with distances.
```

### WO-3 — PTT, Mute, Settings, Ducking, Disposal-Audit

```
VOICE CHAT WO-3 — controls + lifecycle polish

Target:   Push-to-talk key (rebindable), mute toggle, voice volume in the
          settings panel, game audio ducks while a teammate speaks, and a
          full teardown audit proves nothing leaks.

In-Scope Whitelist:
  - client/src/0-foundation/foundation/KeybindingStore.ts (action 'voice_ptt',
    default key — follow the existing default-table pattern)
  - Settings panel (voice volume slider + mute; follow the 2026-10-14 wave's
    panel structure — voice volume MUST actually be read by the voiceBus;
    a control that reads nothing is a field that lies)
  - client/src/2-systems/gameplay/systems/feel/AudioDucking.ts (duck game
    audio while voice energy detected / peer speaking)
  - VoiceChatSystem (mic start only after AudioUnlock gate; PTT semantics:
    track.enabled toggled, not getUserMedia per press)

Traps & Guardrails:
  - MIC GATE: no getUserMedia before the existing AudioUnlock gesture —
    a prompt on page load is both a UX and a browser-policy failure.
  - DISPOSAL TEST is the point of this WO: session end => track.stop(),
    pc.close(), listeners off, ducking restored. Mutation: removing the
    teardown must fail the test.
  - PTT must not fire while an input context is 'ui' or 'editor'
    (InputContextManager rule from AGENTS.md §5).
  - Mute is local-only presentation; never a server round-trip.

Deterministic Acceptance Test:
  - npx vitest run --config test/vitest.config.ts test/network/VoiceChat.controls.test.ts
      1. PTT keydown => track.enabled true; keyup => false (via real
         InputRouter path, not the private method);
      2. settings volume 0.25 => voiceBus gain 0.25 (the control is READ);
      3. teardown => stop/close/disconnect spies all called, ducking gain
         restored (mutation: drop the teardown => test fails);
      4. mic NOT requested before unlock gesture (spy on getUserMedia).
  - npm run type-check + touched tests green; report names the default PTT
    key and where it is rebindable.
```

---

## 3. Bekannte Ausfälle — ehrlich

- **~5–10 % der Verbindungen** scheitern hinter hartem NAT ohne TURN.
  STUN (kostenlos) reicht als Start; TURN (coturn) nachbauen, wenn es stört —
  TURN ist der einzige Punkt, an dem Voice pro Byte serverseitig kostet.
- **Mesh-Grenze ~8–10 gleichzeitige Sprecher** — darüber wird ein SFU nötig.
  Bei euren Match-Größen nicht absehbar.
- **Echo** kommt vom Browser-AEC (getUserMedia-Constraints) + `AudioDucking`
  in den eigenen Lautsprechern — kein Eigenbau nötig.
