# Session handover — 2026-10-29

Scope: one bug, reported as "the pistol or weapons are not registering their aim
down sights". Every claim below was produced by the command shown next to it.

---

## 1. The bug was a dead optional call, not a missing feature

ADS was fully implemented and never reached:

```
PlayController.handlePointerDown   (right button)
  -> Engine.getWeaponPresentationSystem?.()      // ambient global, not an import
  -> globalThis.Engine                            // built by mountEngineGlobalProxy()
  -> 14-name hand-written allow-list              // this name was NOT on it
  -> undefined
  -> ?.()                                         // no-op
```

`global.d.ts` declares `Engine` with `[key: string]: any`, so the call compiled;
`?.()` swallowed the absence. No error, no warning, and `ADS.test.ts` was green
because it tested `setAds()` directly and never asked who calls it.

The proxy is a **second declaration of the facade's surface**, and only the
facade's own exports are authoritative. It had already rotted once (the docblock
records nine modules that threw `Engine.getEngineController is not a function`
inside the router's per-handler catch). Adding the two names back would have
been the same bug with a shorter fuse.

`getGasAbilitySystem` was missing from the same list, so skill-tome casting from
`PlayController` (`SkillCastInputTrigger` -> `activateResolvedSkill`) was dead
for the same reason. One fix, two features.

## 2. What changed

`client/src/0-foundation/foundation/EngineGlobals.ts` only (plus tests).
`RUNTIME_PROXY_MEMBERS` is gone; `globalThis.Engine` is now a `Proxy` that reads
the member off `__Engine` on access:

| state | answer |
|---|---|
| facade parked, member is a function | forwarder bound to the facade (cached, so identity holds) |
| facade parked, member is a value | the value |
| facade parked, member absent | `undefined` — a typo stays observable |
| facade not parked yet | forwarder returning `null` ("not initialised") |

`time` / `random` / `timer` stay on the proxy target, unchanged.

`PlayController` was deliberately **not** edited: another agent has uncommitted
freelook work in it, and the file's convention is the ambient global (it already
calls `Engine.getEntityManager` / `getToolbarSystem` that way). The seam is now
correct for every call site, present and future.

## 3. Evidence

```
npx vitest run --config test/vitest.config.ts \
  test/client/foundation/EngineGlobals.test.ts \
  test/client/engine/foundation/PlayController.ads.test.ts
# before the fix: 9 failed | 5 passed   (right-click never reaches setAds)
# after:          14 passed
```

```
npx vitest run --config test/vitest.config.ts \
  test/client/gameplay/ADS.test.ts test/client/gameplay/AdsCameraFov.test.ts \
  test/client/foundation/EngineGlobals.test.ts \
  test/client/engine/foundation/PlayController.ads.test.ts \
  test/client/engine/foundation/PlayController.mouseSettings.test.ts \
  test/engine/CameraStateAdapter.test.ts test/core/EngineController.test.ts
# 7 files, 44 tests passed
```

Mutation-checked, each one restored afterwards:

| mutation | result |
|---|---|
| restore the 14-name allow-list in the proxy | 8 of 14 fail (5 of 9 in `EngineGlobals`, 3 of 5 in `PlayController.ads` — including the real `InputRouter` case) |
| absent member collapses to `null` | 1 fail (the typo-vs-uninitialised case) |
| forwarders not cached | 1 fail (identity case) |
| `captureCameraBase` stops subtracting fov offsets | 1 fail, "difference is 14" |

Live, in the dev bundle (`localhost:3000`, Playwright, no test doubles):

```
window.Engine.getWeaponPresentationSystem()  -> object   (was: undefined)
fov before / during / after setAds           -> 75 / 61 / 75   (delta exactly -14)
isAdsActive                                  -> true, then false
pageerrors                                   -> none
```

What is NOT measured live: a physical right-button press inside a running
match. The headless page boots into the editor, and the `ui:toggle-editor-play`
event did not move it to play mode without a loaded session, so the browser
event itself could not be delivered to a live match. That last hop is pinned
instead by the `InputRouter` case in `PlayController.ads.test.ts`, which drives
a real router in game context with a real `PlayController` (and asserts the
same press does NOT reach ADS from editor context).

## 4. Deliberately out of scope

- **ADS does not change weapon spread.** `WeaponSystem` fires `stats.spread` and
  reads no ADS state; aiming narrows the camera and centres the viewmodel only.
  Wiring accuracy to ADS is a balance decision, not a bug fix.
- **`docs/AGENT_DOCTRINE.md` / `AGENTS.md` are lead-only** (see §9 of the
  contract). This shape ("a hand-maintained list of a module's members is a
  second owner of that surface") belongs in §3; the long-form guard is the
  header of `test/client/foundation/EngineGlobals.test.ts`. It is not a
  validator rule: the defect is semantic (which members the facade really has),
  and a static rule would have to re-derive the facade's exports — a third
  declaration of the same surface.

## 5. Still open, not mine

`npm run type-check` fails on four foreign errors in the in-flight voice work:
`VoiceSignalKind` / `VoiceSignalCommand` missing from `@shared/contracts`, the
`VOICE_SIGNAL` payload mismatch, and `IStatePersistenceService` in
`RuntimeMixerPlugin`. `npm run validate:architecture` is clean (0 violations,
ratchet 1,142 of 1,149).
