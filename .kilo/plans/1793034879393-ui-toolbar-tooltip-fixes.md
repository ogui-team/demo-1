# Fix Plan — UI/UX: Toolbar Cooldown Bars, Weapon Slot Color, Tooltip +12, Escape Twice

**Goal:** Fix UI polish issues: two cooldown bars per toolbar slot (remove duplicate), weapon slot should be white not black (skeleton choice), tooltip +12 upgrade should update damage, Escape should open menu in one press (not two — pointer lock then menu).

**Agent:** client-ui-ux

**Evidence from playtest (Session A4/A5):**
- `K5 Inventory weapon slot view` — "two cooldown bars in each of the toolbar slots, why and can we remove one? what are they" / "black sort of square holds the weapon, it should be white tho as i chose the skeleton"
- `K6 Tooltip reader with no writer` — "data gets shown, but +12 ing an item didnt update or increase the damage in the menu inventory"
- `A5.1 Settings` — "i have to press escape twice to once deactivate pointer lock and then to open the menu"
- `A4.9 Tooltip` — "hovering over an item shows some stuff in the inventory at the bottom left, but not in an overlay that pops up above the item that the user hovers over"

**Code to inspect:**
- `client/src/4-runtime/ui/InventoryGridUI.ts` — toolbar slot rendering, cooldown bars, weapon slot in equipment panel, tooltip `_showInfo`.
- `client/src/4-runtime/ui/ToolbarSystem.ts` — toolbar slot state, cooldown bar duplication.
- `client/src/4-runtime/ui/SettingsPanel.ts` / keybinding — Escape handling, pointer lock interaction.
- `client/src/4-runtime/runtime/bootstrap/bootstrapInputStack.ts` — input contexts (editor/game/ui), Escape routing.
- `client/src/2-systems/gameplay/systems/spawning/PrefabSystem.ts` — item metadata (enhancementLevel, affixes) read by tooltip.

**Steps:**
1. Reproduce: Open inventory, observe two cooldown bars per toolbar slot, weapon slot black square, hover item → tooltip at bottom left (no popup), +12 upgrade doesn't change damage. Press Escape → need two presses.
2. Toolbar cooldown bars: find why two bars render per slot; remove duplicate.
3. Weapon slot color: equipment panel renders weapon slot as black square; make it white (or respect skeleton choice).
4. Tooltip: make hover show popup overlay above item; wire +12 enhancement to update damage display.
5. Escape: route Escape through input context so one press opens menu (release pointer lock + open menu in same frame, or prioritize menu open).

**Verification:**
- Inventory: one cooldown bar per toolbar slot, weapon slot white, tooltip popup above item on hover, +12 updates damage.
- Escape: one press opens menu from play.
- `npm run type-check`
- `npx vitest run --config test/vitest.config.ts test/client/engine/ui`
- Re-run Session A4.1, A4.5, A4.9, A5.1 and K5/K6 from the playtest plan: Worked? = Y

**Playtest reference:** `.kilo/plans/1793034879393-aurelia-hub-playtest.md` (Session A4, A5, K5/K6)