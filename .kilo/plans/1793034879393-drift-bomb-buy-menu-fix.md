# Fix Plan — Drift Bomb Buy Menu Unclickable + Wrong Loadout

**Goal:** In Drift Bomb singleplayer, the buy menu should be clickable during the 20 s buy phase, credits should spend, and the loadout should reflect purchases — not silently switch to the Aurelia hub kit (spirit staff, shotgun, frost nova) after initialization.

**Agent:** client-gameplay

**Evidence from playtest (Session C):**
- `C1.1 Lobby opens` — "no character selection when i host the singleplayer; when i host multiplayer i only see team select."
- `C1.4 Buy phase` — "i cannot click anything in the buy menu although i have money, and after the initialization i get a total loadout change? from knife and bomb to spirit staff, shotgun and frost nova."
- `C1.5`–`C1.7` — cannot test because buy phase blocks progression.

**Code to inspect:**
- `client/src/2-systems/gameplay/modes/DriftBombMode.ts` — `onInit`, `beginMatchFromLobby`, `applyBuyLoadout`, `spendCredits`, buy phase timer.
- `client/src/2-systems/gameplay/modes/DriftBombUIController.ts` — buy menu UI, click handlers, credit display.
- `client/src/2-systems/gameplay/modes/DriftBombRoundManager.ts` — round phase transitions (buy → action).
- `client/src/4-runtime/runtime/GameLaunchCoordinator.ts` — drift bomb launch path, loadout grant at initialization.

**Steps:**
1. Reproduce: Host drift bomb singleplayer, enter buy phase, try to click buy menu items. Observe: nothing clickable; loadout switches to hub kit after init.
2. Trace buy menu input: is pointer lock capturing clicks? Is the menu rendered on top of the game canvas? Are click handlers wired?
3. Trace loadout: where does "spirit staff, shotgun, frost nova" get granted after initialization? Confirm it's the aurelia_hub loadout leaking into drift bomb.
4. Fix buy menu click handling so purchases spend credits and apply to loadout.
5. Fix loadout initialization so drift bomb starts with knife + bomb, not the hub kit.

**Verification:**
- Start drift bomb singleplayer, buy phase: buy menu clickable, purchases deduct credits, loadout reflects purchases.
- Round transitions from buy → action correctly.
- `npm run type-check`
- `npm run validate:architecture`
- Re-run Session C1.1–C1.7 from the playtest plan: all Worked? = Y

**Playtest reference:** `.kilo/plans/1793034879393-aurelia-hub-playtest.md` (Session C, C1.1–C1.8)