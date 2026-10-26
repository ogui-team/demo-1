# Fix Plan — Audio: Loud Start Then Quiet + Music Volume Slider Not Affecting In-Game Music

**Goal:** Audio should not blast loudly at engine start before settling to settings volume; the music volume slider should actually affect in-game music playback (currently master works, music doesn't).

**Agent:** audio

**Evidence from playtest (Session A6 + global notes):**
- `A6.1 Music` — "nope, the main menu is good but the actual game music is bad"
- `A6.2 Volume` — "master volume works, music doesnt.."
- Global note: "when starting the engine the audio is very loud for a short amount of time before becoming quiet (due to my settings) this is always very jarring.."
- `K7 Music` — "music in game is a slow beep sometimes changing pitch.. we had this cool chiptune once, no clue where it went.."

**Code to inspect:**
- `client/src/2-systems/gameplay/systems/audio/**` — audio engine, music playback, volume application.
- `client/src/4-runtime/runtime/AudioPlugin.ts` — audio service, volume state, deterministic audio intents.
- `client/src/4-runtime/runtime/SettingsPlugin.ts` — settings service, music volume persisted field (consumer check).
- `client/src/assets/audio/**` — beat sequencers, sample packs, `engine-beats.ts`, `aurelia-beats.ts` (unwired chiptune).
- `client/src/4-runtime/runtime/bootstrap/bootstrapClientRuntime.ts` — audio initialization at startup (loud burst source).
- `KeybindingStore`/`SettingsPanel` — music volume slider wiring (is it connected to the audio engine?).

**Steps:**
1. Reproduce: Start engine, observe loud burst then quiet. Change music volume slider, observe in-game music unchanged.
2. Trace audio initialization: where is the initial volume set? Is it ramping from 0 or starting at full then ducking?
3. Trace music volume slider: does it write to a persisted field with no consumer? (AGENTS.md "a field that lies" trap.)
4. Fix startup audio ramp: fade in from silence or start at settings volume.
5. Fix music volume consumer: connect the slider to actual music playback gain.
6. Consider wiring the chiptune sequencers (`engine-beats.ts`, `aurelia-beats.ts`) if the slow beep is the only playback path.

**Verification:**
- Engine start: audio fades in from silence or starts at settings volume, no jarring loud burst.
- Music volume slider: changing it changes in-game music volume.
- `npm --prefix client run type-check`
- `npm --prefix client run build`
- `ls client/dist/assets/audio/` lists samples the sequencers request.
- Re-run Session A6.1–A6.2 and K7 from the playtest plan: Worked? = Y

**Playtest reference:** `.kilo/plans/1793034879393-aurelia-hub-playtest.md` (Session A6, K7, global notes)