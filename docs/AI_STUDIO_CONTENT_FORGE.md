# Google AI Studio — Content Forge Apps (Props / FX / Quests)

**The idea, in WC3 terms:** the Object Editor. A separate brain that speaks your
engine's *native data format*, so authoring a prop or a quest chain is a
description, not a coding session. Not a map editor — a **content** editor.
Output is DATA, never engine code; your coding agents still wire it in and run
the gate.

**The honest constraint, found on 2026-10-28:** `origin` is
`https://github.com/ogui-team/demo-1.git` and the repo is **private** (404 from
outside). A generated AI-Studio app therefore cannot `fetch()` your contracts
live, and "just reference my GitHub" will not work. The fix is the **context
pack**: the real type contracts, extracted from the real source files, pasted
inline into each app's build prompt. When the contracts change, re-paste the
pack (§5 tells you exactly which file each rule came from, so you can spot
drift).

---

## 0. The architecture, one screen

```text
┌────────────────────────────┐  ┌─────────────────────────────┐
│  APP 1: PROP & FX FORGE   │  │  APP 2: QUEST & SCRIPT      │
│  describe → JSON + preview │  │  describe → QuestDefinition │
└─────────────┬──────────────┘  └──────────────┬──────────────┘
              │  export: .ts file + registration diff / checklist
┌────────────────────────────┐                 │
│  APP 3: WEAPON FORGE       │                 │
│  describe + sliders →      │                 │
│  WeaponDefinition + feel   │                 │
└─────────────┬──────────────┘                 │
              └──────────────┬─────────────────┘
                             ▼
        You paste the export into a chat with your coding agent, plus the
        handoff template (§4). The agent registers it in the real file,
        type-checks, runs the touched tests. The Co-Lead brain
        (docs/AI_STUDIO_CO_LEAD.md) reviews that agent's report as usual.
```

Why this split is safe for *your* engine specifically:

- Everything procedural → a prop IS data (`compositeMesh` of primitives). No
  asset pipeline to bypass. The app cannot possibly break what has no binary.
- `PrefabSystem.toSpawnDef` stays the **single owner** of prefab → renderData.
  The app's preview renderer is a *mirror* of that mapping, clearly labelled —
  never a second owner (doctrine §8: two builders of one mapping = drift).
- The quest contract is already a **frozen union**
  (`packages/shared-contracts/src/gameplay/quest-contracts.ts`), so an
  app that emits it can be validated mechanically, by shape, in the browser.

---

## 1. App 1 — PROP & FX FORGE

### Setup

1. AI Studio → **Build / Create app** → paste the block in §1b into
   *"Describe the app and let Gemini do the rest"*.
2. Let it generate; then use the app: describe on the left, preview in the
   middle, export on the right. Two tabs: **Prop** and **Effect**.
3. Export → `Copy TypeScript block` → paste into a chat with your coding agent
   (template in §4).

### <a id="p1b"></a>1b. The build prompt — copy everything between the markers

````
<<<APP1-PROMPT-BEGIN>>>
Build a single-page web app called "Prop & FX Forge" — a content authoring
tool for a browser 3D game engine. It turns a natural-language description
into engine-conformant DATA. Use the Gemini API (already available in this
app builder) for the description→JSON step, and a strict hand-written
validator for the conform step. If a JS library is needed, load three.js
from an ESM CDN import map; if that is not possible, fall back to a
plain-canvas orthographic preview.

## Layout
Left column: a textarea "Describe your prop", a small family selector
(tropical horror / dark fantasy / generic), and a Generate button.
Center: a live 3D (or canvas) preview with orbit drag and a 1.7 m humanoid
reference box for scale.
Right column: the generated JSON in a code block, a validation report list,
and two buttons: "Copy TypeScript block", "Download .json".
Two tabs at the top: PROP and EFFECT. Same layout for both.

## The engine contract this app must speak (embedded, authoritative)
The output is DATA in the engine's prefab format. The app never writes
engine code, never invents field names.

### PROPS — prefab JSON shape
{
  "prop_jungle_idol_cursed": {
    "name": "Cursed Jungle Idol",
    "entityType": "Prefab_Prop",
    "color": 3808015,
    "networked": true,
    "compositeMesh": [ ...CompositeMeshPart[]... ],
    "collider": { "shape": "box", "size": { "width": 1.8, "height": 2.2, "depth": 1.8 } },
    "components": [ ...optional light component... ],
    "tags": ["idol", "cursed", "prop"]
  }
}

Rules, enforced by the validator, each with a visible pass/fail row:
- Key: snake_case, prefix "prop_".
- "color": a DECIMAL number (not hex) — the prefab's identity colour.
- "networked": true unless the user explicitly opts out.
- compositeMesh part type: ONLY "box" | "sphere" | "cylinder" | "cone".
- Part "color": a CSS HEX STRING ("#1a2b3c") — note this differs from the
  prefab-level decimal color, and the app must show both formats correctly.
- Part "scale": [x, y, z] METERS of extent (a box with scale [0.22,1.8,0.22]
  is a 1.8 m tall post). Part "position": [x, y, z] CENTER in meters.
- Part "animation": omit, or ONLY "wiggle" | "float" | "none". Suggest
  "wiggle" for foliage/thin parts, "float" for small glowing orbs.
- Ground rule (validator must WARN, never silently fix): every part's bottom
  = position.y - scale.y/2 must be >= -0.05. Props sit ON the ground; a part
  whose bottom is below y=-0.05 is floating or sunk.
- Scale sanity: reject any part extent > 8 m or < 0.02 m; warn above 4 m.
- collider.shape: ONLY "box" | "sphere" | "capsule". Collider "height" should
  be within ~30% of the tallest part top (position.y + scale.y/2); warn if not.
- components: only { "name": "light", "data": { "type": "point", "color":
  <decimal>, "intensity": <2.0–4.0>, "distance": <8–16>, "flickering": <bool> } }.
  Lights are OPT-IN: offer a checkbox "emits light", default off. A flickering
  light is for torches/altars/orbs, not every bush.

### EFFECTS — VFX preset JSON shape
{
  "spiritBurstGreen": {
    "label": "Spirit Burst (green)",
    "capacity": 24,
    "spawnRate": 0,
    "loop": false,
    "burstCount": 16,
    "volume": { "x": 0.12, "y": 0.12, "z": 0.12 },
    "lifetime": { "min": 0.08, "max": 0.18 },
    "startSize": { "min": 0.08, "max": 0.16 },
    "endSize": { "min": 0.02, "max": 0.05 },
    "velocity": { "min": { "x": -0.45, "y": -0.1, "z": -0.45 },
                  "max": { "x": 0.45, "y": 0.35, "z": 0.45 } },
    "gravity": -0.08,
    "colorStart": 14544857,
    "colorEnd": 7914406,
    "additive": true,
    "billboard": true
  }
}

Rules:
- Key: camelCase. "label": human readable.
- Two archetypes the generator must pick from and label visibly:
  BURST (spawnRate 0 + burstCount > 0, loop false — for impacts/casts) vs
  STREAM (spawnRate > 0, loop true, burstCount omitted — for torch smoke,
  fireflies, waterfalls).
- burstCount <= capacity, always. capacity 12–64.
- colorStart/colorEnd: DECIMAL numbers. The preview must lerp start→end over
  the particle lifetime so the user SEES the fade.
- gravity negative = rises (embers/spirit), positive = falls (rain/debris).
- additive + billboard = glowing magic; non-additive = smoke/leaves.
- Every range: {min, max} with min <= max, validator enforced.

## Preview behaviour
Prop: build every compositeMesh part as a THREE box/sphere/cylinder/cone at
its position with its scale, MeshLambertMaterial + flatShading: true (the
engine's structural style), hex colors as given. Animate "wiggle" parts with
a small rotation oscillation and "float" parts with a vertical bob, so the
user sees the motion before it ships. Draw the 1.7 m reference box next to it
in translucent grey. Ground: a light grid at y=0.
Effect: run a tiny local particle sim of the preset — spawn burst/stream into
a point buffer, lerp size and colour, apply gravity, billboard squares,
additive blending when flagged. This is a LOOK-ALIKE preview, not the engine
simulator; label it "preview approximation".

## Export — three artifacts, because "understood by the engine" is the point
Export produces THREE clearly separated artifacts, each with its own copy
button:

A) THE DATA FILE — a COMPLETE, ready-to-save TypeScript file, e.g.
forge_tropical_01.ts, containing the import line and the exported const:
  import type { PrefabDefinition } from '../../2-systems/gameplay/systems/spawning/PrefabSystem';
  export const FORGE_TROPICAL_PREFABS: Record<string, PrefabDefinition> = {
    'prop_jungle_idol_cursed': { ...exactly the validated JSON... },
  };
The import path is FIXED and shown in the app; the filename follows
forge_<family>_<nn>.ts. Header comment on line 1:
  // generated by Prop & FX Forge · contract 2026-10-28 · REVIEW BEFORE MERGE

B) THE REGISTRATION DIFF — a two-line patch for
client/src/assets/prefabs/index.ts, shown as a copyable before/after:
  + import { FORGE_TROPICAL_PREFABS } from './forge_tropical_01';
  + ...FORGE_TROPICAL_PREFABS,
This is the ONLY code the engine needs, and it names its own file. Nothing
is left for a human to guess.

C) THE JSON — the raw validated data, for diffing or non-TS use.

The preview and the JSON view always agree with artifact A — A is generated
from the same object, never re-serialized by hand.

## Tone of the UI
Encouraging, designer-first. Validation rows are friendly sentences
("Bottom of 'trunk' sinks 0.3 m below ground — nudge position.y to 0.9"),
never raw jargon. When Generate produces a schema violation, auto-repair the
obvious ones (clamp ranges, fix bottom-on-ground) and LIST every repair.
Never silently drop a part.
<<<APP1-PROMPT-END>>>
````

---

## 2. App 2 — QUEST & SCRIPT FORGE

### Setup

Same flow: **Build** → paste §2b → generate. The app authors
`QuestDefinition` objects (the engine's real frozen contract) and validates
script-intent chains against the engine's real `GameplayCommand` vocabulary —
it refuses to invent commands, which is the whole point: an invented command
is a dead feature (doctrine: a correct answer to a question nobody asked).

### <a id="p2b"></a>2b. The build prompt

````
<<<APP2-PROMPT-BEGIN>>>
Build a single-page web app called "Quest & Script Forge" — an authoring
tool for a browser MMO-ish engine's quest system. Natural language in,
frozen-contract JSON out. Use the Gemini API (available in this app
builder) for description→JSON, and a hand-written strict validator for the
contract. No 3D preview needed; use a clean two-pane layout.

## Layout
Left: textarea "Describe the quest chain", small controls (cadence
once/daily, tier number, chains on/off), Generate button.
Right: the generated JSON, a validation report, and buttons "Copy
TypeScript block" / "Download .json". Below the JSON, a "Checklist of ids to
verify in the engine" panel.

## The engine contract (embedded, authoritative)
A quest is an immutable QuestDefinition:

{
  "id": "quest_swamp_heart",
  "title": "The Heart of the Mire",
  "summary": "One or two sentences the NPC would actually say.",
  "giverNpcId": "npc_mire_shaman",
  "cadence": "once",              // or "daily"
  "tier": 2,                      // ladder position
  "chains": true,                 // false for dailies
  "objectives": [
    { "kind": "kill",  "enemyFamily": "jungle_stalker", "required": 8 },
    { "kind": "visit", "npcId": "npc_mire_shaman",     "required": 1 },
    { "kind": "gather","resourceId": "res_glow_moss",  "required": 12 }
  ],
  "rewards": { "gold": 250, "items": [ { "itemId": "item_tome", "count": 1 } ],
               "weaponPlusTierSteps": 1, "xp": 800 }
}

Validator rules, each a visible row:
- id: snake_case with prefix "quest_".
- objectives is a UNION of exactly three kinds — kill | visit | gather —
  nothing else. An objective missing its discriminant field is a hard error.
- kill: enemyFamily is a string OR null (null = count anything; allowed and
  meaningful for low-tier quests).
- visit: required MUST be 1 (a repeat visit has nothing left to describe —
  use more objectives instead). Enforce, do not warn.
- gather: resourceId string, required >= 1.
- rewards.gold >= 0, xp >= 0, weaponPlusTierSteps >= 0 (it is a NUMBER OF
  STEPS on the plus ladder, not a target tier — never emit a tier number
  here), items[] optional but every item needs itemId + count >= 1.
- cadence "daily" => chains must be false. A daily is never gated by the
  ladder; if the user sets daily + chains, block generation and explain why
  in a friendly sentence.
- tier: integer >= 1. In a multi-quest chain, tiers must be strictly
  increasing; equal tiers are allowed only when chains=false.
- summary: 1–2 sentences, in the giver's voice, no meta talk ("this quest
  rewards XP" is banned — the validator rejects it).

## Script-intent mode (second tab, "SCRIPT")
The engine exposes this exact command vocabulary — the app may ONLY compose
these, and must hard-error on anything else the model tries to use:
weapon_equip, weapon_reload, player_shoot, use_ability, quest_accept,
quest_claim, quest_visit, waypoint_discover, waypoint_teleport
(+ debug_set_status_movement, allowed only when the user toggles "debug tool").
A script is an ordered list of { "when": <trigger>, "then": <command> }
pairs where trigger is one of: player_enters_ring, player_speaks_to,
quest_claimed, waypoint_discovered, day_rollover.
The app renders the chain as a readable table (WHEN → THEN) above the JSON,
because that is how a designer reads it.

## The id checklist (important, do not skip)
The app cannot see the engine's NPC / enemy-family / resource / item tables.
So it collects every id it used (giverNpcId, objective npcIds, enemyFamily,
resourceId, itemIds) into a panel that says: "Verify these exist in the
engine — copy this list to your agent." Unverified ids are marked with a
dotted underline in the JSON view. Never invent an id silently and never
auto-connect an unknown id to a "similar" one.

## Export
Copy button emits a TypeScript block for the quests file, e.g.
  quest_swamp_heart: { ...validated definition... },
with header comment: // generated by Quest & Script Forge · contract 2026-10-28 · ids unverified
<<<APP2-PROMPT-END>>>
````

---

## 2b. App 3 — WEAPON FORGE (Presets + Feel-Panel)

Your `WEAPON_PRESETS` live in **`packages/shared-contracts/src/gameplay/weapons.ts`**
— shared contracts, and per `AGENTS.md` §9 that is a **lead-only** file. So the
app must NEVER say "paste into weapons.ts". The engine already provides the
supported seam: `WeaponSystem.registerDefinitions(defs)` — documented on the
method itself as *"Register a map of additional weapon definitions on top of
(or overriding) the built-in presets. Call this with `ProjectConfig.weapons`
during boot."* The export targets that seam. Data in, one call out, contract
untouched.

### Setup

**Build** → paste the block below → generate. Tabs: **GUN** / **BOW & MELEE**
/ **FEEL CHART**.

### The build prompt

````
<<<APP3-PROMPT-BEGIN>>>
Build a single-page web app called "Weapon Forge" — a designer tool that
turns a weapon description into a validated WeaponDefinition for a browser
game engine, with a "feel panel" that shows what the numbers will play like
BEFORE anything ships. Use the Gemini API (available in this app builder)
for description→JSON, plus a strict hand-written validator. Two-pane layout:
left = description textarea + stat sliders, right = JSON + validation rows +
export buttons.

## The engine contract (embedded, authoritative)
A weapon is a WeaponDefinition object:

{
  "name": "Quetzal Bow",
  "fireMode": "projectile",
  "triggerMode": "semi",
  "damage": 32,
  "damageType": "generic",
  "fireRate": 1.0,
  "recoil": 0.15,
  "range": 60,
  "spread": 0.004,
  "magazineSize": -1,
  "charge": { "drawTime": 0.45 },
  "projectile": { "speed": 34, "lifetime": 2.5, "radius": 0.08,
                  "gravityScale": 0.35 },
  "pickupPrefab": "pickup_weapon_quetzal_bow"
}

Field meanings, so sliders are labelled like a designer talks:
- fireMode: HOW the shot is delivered — "hitscan" | "projectile" | "burst".
  It is delivery PLUS cadence, deliberately.
- triggerMode: ORTHOGONAL axis — does HOLDING the button keep firing.
  "semi" | "auto". Omitted means semi. The app must SHOW this default as
  text: "no triggerMode = semi (single shot per press)".
- charge: { drawTime: <seconds> } — a THIRD trigger shape: hold to draw,
  release to fire, release before drawTime = snap shot, nothing spent.
- damageType: "bullet" | "explosion" | "melee" | "fire" | "poison" | "fall"
  | "generic".
- fireRate: shots per second. magazineSize -1 = UNLIMITED (no reload).
- projectile: REQUIRED when fireMode is "projectile". Fields: speed,
  lifetime, radius, optional splashRadius, splashDamage, gravityScale.

## Validator rules — every row visible, friendly sentences
- name required, non-empty. fireMode required, in the union. damage >= 0,
  fireRate > 0.
- fireMode "projectile" WITHOUT a projectile block = HARD ERROR with the
  friendly text: "A projectile weapon needs its projectile block — without
  one the shot has no speed or lifetime and the engine cannot draw it."
- fireMode "burst" WITHOUT burstCount >= 2 and burstInterval > 0 = HARD
  ERROR, same spirit.
- fireMode "hitscan" WITH a projectile block = WARN (contradiction; the
  projectile block would sit unread).
- burstCount/burstInterval present but fireMode not "burst" = WARN.
- charge.drawTime <= 0 = HARD ERROR. charge + triggerMode "auto" = WARN
  ("hold-to-draw and full-auto fight each other — pick one").
- magazineSize -1 (unlimited) with reloadTime present = WARN ("unlimited
  weapons do not reload; drop reloadTime").
- magazineSize > 0 without reloadTime = WARN with the suggested default
  (1.5s) as a one-click apply.
- spread/recoil/range sliders show the CURRENT ROSTER as reference marks so
  the designer balances against what exists, not against vibes. Reference
  values baked in: pistol damage 25 / fireRate 2.5 / spread 0.01;
  shotgun damage 25 / pellets 8 / spread 0.09; SMG damage 14 / fireRate 11.

## The FEEL panel (this is the reason the app exists)
Compute and display, updating live as sliders move:
- DPS = damage × fireRate × (pellets or 1), and burst DPS separately.
- "Shots to kill" against a health input (default 100).
- A comparison bar: this weapon vs pistol/shotgun/SMG reference, same axis.
- Reload downtime: magazineSize / fireRate = seconds of fire, then reloadTime
  gap, drawn as a simple on/off timeline strip.
- For projectile weapons: travel time to a target at "range" distance =
  range / speed seconds, shown as a number with the note "at 60 m the target
  has X ms to dodge".
The panel is labelled "feel preview — numbers, not the engine simulator".

## Export — three artifacts, because "understood by the engine" is the point
A) THE DATA FILE — a complete TypeScript module, e.g. forge_weapons_01.ts:
   import type { WeaponDefinition } from
     '../../packages/shared-contracts/src/gameplay/weapons';
   export const FORGE_WEAPONS_01: Record<string, WeaponDefinition> = {
     quetzalBowForge: { ...validated definition... },
   };
   Header line: // generated by Weapon Forge · contract 2026-10-28 · REVIEW BEFORE MERGE
   Key naming: camelCase. The complete roster of existing keys (single
   source for the id dropdown, the duplicate check AND the slider reference
   marks — a key NOT in this list is a NEW key; flag the row "NEW KEY — the
   engine agent must add it to WEAPON_PRESETS first" and never auto-append
   a suffix on collision: ask the designer for another id):
     const WEAPON_ROSTER = ['pistol', 'shotgun', 'smg', 'rifle', 'burstRifle',
       'grenadeLauncher', 'flareGun', 'macuahuitl', 'shortsword', 'longsword',
       'dagger', 'club', 'spiritSwarmStaff', 'poisonBlowgun', 'revolver',
       'machinePistol', 'repeater', 'marksmanRifle', 'scatterGun',
       'autoShotgun', 'nailgun', 'arcProjector', 'flamethrower',
       'plasmaCarbine', 'warScythe', 'glaive', 'stoneHammer', 'karambit',
       'knife', 'boneCudgel', 'spiritLantern', 'boneCaster', 'shortswordDawn',
       'bastardSword', 'runicAxe', 'halberdEclipse', 'warHammer', 'jadeDagger',
       'cenoteScythe', 'sunDiscGlaive', 'jungleCrossbow', 'quetzalBow',
       'fireStaff', 'soulLanternMace', 'crownsword', 'longbow', 'recurveBow',
       'duelingPistol'];
   (snapshot 2026-10-28 — all 48 keys of WEAPON_PRESETS in
   packages/shared-contracts/src/gameplay/weapons.ts. The repo regenerates
   this list via `npm run rosters` → docs/AI_STUDIO_ROSTERS.md; re-paste when
   it changes. The app must not maintain its own list. Note the naming is
   camelCase: warHammer, jungleCrossbow, fireStaff — never snake_case.)
B) THE REGISTRATION NOTE — not a code diff, because presets are added
   through a CALL, not an import. Copyable text:
   "Wire via the engine's supported seam: weaponSystem.registerDefinitions(
    FORGE_WEAPONS_01) — the method docblock names ProjectConfig.weapons as
    the intended caller. The file that owns that call is an ENGINE decision;
   hand this to your agent with the note."
C) THE CHECKLIST — the ids this weapon touches, with the silent-failure
   warnings, each as its own row:
   - "pickupPrefab 'pickup_weapon_x' — must exist as a pickup prefab, or the
     world drop has NO MODEL. Item ids follow weapon_<presetKey>; loot
     resolution strips the prefix and looks the key up. A missing preset is
     a NORMAL RETURN VALUE, so nothing complains — the drop just silently
     has no model, no projectile and no draw. This exact bug shipped once."
   - "Server catalog: multiplayer loot/drops need the id registered
     SERVER-side too. One-sided registration = the weapon works in
     singleplayer and resolves as 'unknown item' online."
   - "Viewmodel: resolveWeaponSilhouetteClass(weaponKey) is the single
     authority on which shape draws. A NEW key falls to its default
     silhouette — add a case there (engine code, agent's job) or the weapon
     registers fine and draws as a grey box."
The checklist exists because three separate places must agree for a weapon
to be REAL; the app can only check the data, so it names the other two
instead of pretending.
<<<APP3-PROMPT-END>>>
````

The weapon app is your doctrine in miniature: the 2026-10-15 handoff's exact
bug — a bow that dropped, had no model, no projectile, no draw, and every
layer said "unknown item" like that was a normal answer — is now a **warning
row the app shows before the data ever reaches an agent**.

---

## 2c. App 4 — ITEM & TOME FORGE (tomes, consumables, charms + affixes)

Covers the 2026-10-29 wishes: author tomes that grant skills, author charms
carrying affixes/bonuses, author consumables. Every contract below is
verified against engine source 2026-10-29 (`CatalogItem`,
`FrontierCharmDefinition`, `FRONTIER_LOOT_AFFIXES`,
`ABILITY_VALIDATION_PROFILES`, the five seams). Steal the row-by-row
validator and the three-artifact export from the other forges — this is the
same doctrine pointed at the inventory layer.

### Setup

**Build** → paste the block below → generate. A kind selector at the top:
**TOME / CONSUMABLE / CHARM** — form, validator rows and export adapt.

### The build prompt — copy everything between the markers

````
<<<APP4-PROMPT-BEGIN>>>
Build a single-page web app called "Item & Tome Forge" — a content
authoring tool for a browser 3D game engine's inventory. It turns a
natural-language item idea (use the Gemini API available in this app
builder for description→data) into engine-conformant DATA with a strict
hand-written validator. Two panes: left = kind selector + description
textarea + form fields; right = frozen JSON + row-by-row validation
report + export toolbar. Designer-first tone in every message.

## The engine contract (embedded, authoritative)

### CatalogItem — the inventory entry (server catalog)
{
  "id": "tome_fireball", "label": "Tome of Fireball", "type": "misc",
  "gridW": 1, "gridH": 2, "maxStack": 1,
  "description": "A scorched leather book. Grants the right to cast Fireball.",
  "stats": {}, "color": "#4a1a1a", "symbol": "FB"
}
- type: exactly one of 'weapon' | 'armor' | 'consumable' | 'ammo' | 'key' |
  'misc' | 'charm' | 'rune' | 'material'.
- gridW / gridH: positive integers (inventory grid cells, 44 px each).
- stats: DISPLAY-ONLY tooltip numbers. The real weapon numbers live in
  WEAPON_PRESETS; a type 'weapon' entry gets an info row: "stats here are
  display only — balance in the Weapon Forge."
- equipment (present iff wearable): 'weapon' | 'helm' | 'armor' | 'gloves' |
  'boots' | 'belt' | 'amulet' | 'ring'. Absent = not wearable — the normal
  case; never emit it as null.

### FrontierCharmDefinition — a charm (separate shared table)
{
  "id": "charm_hunters_tooth", "label": "Hunter's Tooth",
  "size": "small",           // 'small' | 'large' | 'grand'
  "rarity": "common",        // 'common' | 'uncommon' | 'rare' | 'unique'
  "description": "+20% damage against decay husks.",
  "tradeoff": null,          // string | null — what the charm COSTS its wearer
  "bonuses": [ { "kind": "damage_vs_family", "family": "decay-husk", "percent": 20 } ]
}
- id HARD requires the 'charm_' prefix (contract docblock: "Catalog id:
  charm_ prefix, snake_case").
- bonuses: a CLOSED union — an unknown kind is a hard error, because an
  open {stat, value} shape lets a typo render as "does nothing" forever.
  The 11 kinds, each with its own fields:
    damage_vs_family { family, percent }   family = a zone roster variant id
    xp_gain { percent }          stability { percent }
    fire_resist { percent }      loot_quantity { percent }
    low_health_damage { belowHealthPercent, percent }
    crit_chance { percent }      max_health { percent }
    move_speed { percent }       move_speed_on_road { percent }
    affix_pair { affixes: [ <affix id>, <affix id> ] }  // from the six below
- negative percents are legal (charm_martyrs_token ships move_speed -10);
  tradeoff null gets a SOFT row: "the roster's rule: a unique charm with no
  visible downside is a trap the player only finds by equipping it."

### The six loot affixes (the whole affix_pair vocabulary — never invent one)
| id | label | attribute | value | op |
|---|---|---|---|---|
| of_the_ox | of the Ox | Strength | 5 | Add |
| of_the_falcon | of the Falcon | Dexterity | 5 | Add |
| of_the_bear | of the Bear | Vitality | 5 | Add |
| of_the_owl | of the Owl | Energy | 5 | Add |
| of_the_fox | of the Fox | MoveSpeed | 0.4 | Add |
| of_the_lion | of the Lion | DamageMultiplier | 0.06 | MultiplyBase |
Their BIT ORDER IS PERMANENT (they encode into save-file masks; reorder =
silently different affixes in old saves). A seventh affix is an engine
decision: refuse with a row saying exactly that.

### Ability roster — the 19 real ids a tome may grant
const ABILITIES = ['ability_shoot_pistol', 'ability_shoot_shotgun',
  'ability_assault_rifle', 'ability_sniper_shot', 'ability_lightning_chain',
  'ability_launch_grenade', 'ability_flare_shot', 'ability_ice_lance',
  'ability_arcane_burst', 'ability_poison_nova', 'ability_shield_dash',
  'ability_holy_smite', 'ability_incineration_cone', 'ability_arc_ring',
  'ability_summon_skeleton', 'ability_summon_fire_imp',
  'ability_summon_ice_golem', 'ability_summon_shadow_wraith',
  'ability_summon_guardian_drone'];
Engine rule, verbatim: "A player holding a tome in equipment may cast the
skill, regardless of class." The 26 existing tome ids are in ROSTER.tomes
below.

## Validator rules — every row visible, friendly sentences
- id snake_case HARD. Duplicate against the embedded rosters (tomes, charms;
  the full item roster when pasted) = HARD: "two catalog entries sharing an
  id share one item — the engine serves the first and yours silently never
  appears."
- Prefix rows: charm_ HARD (contract); tome_ style-hint only ("all 26
  existing tomes carry it — your call"), same spirit as the other forges.
- type must match the selected kind (library precedent): TOME → 'misc',
  CHARM → 'charm', CONSUMABLE → 'consumable'. Shown as a row.
- gridW/H positive integers. maxStack ≥ 1; tomes and equipment exactly 1.
- symbol 1–4 chars ('FB', 'PST', 'BOOK' are library values); color a valid
  css hex; description non-empty and IN THE ITEM'S VOICE (flavor, lore —
  no meta talk about mechanics or numbers; Gemini's strength).
- stats may be {} (the library's tomes ship {}).
- TOME: granted ability must be in ABILITIES → else HARD row: "NEW ABILITY
  — the engine has no such skill; this tome would sit in the inventory
  granting nothing. Pick an existing ability, or ask your agent for an
  engine work order." Never accept an unknown ability silently.
- CHARM: bonuses.length ≥ 1; every bonus validated against its kind's own
  fields; affix_pair = exactly two ids from the six. Balance INFO rows beyond
  +50% (the library's largest is +20%) — inform, never block.
- Unknown/extra fields: preserved in _designNotes with a visible row each —
  never silently dropped (same rule as Prop & FX Forge round 2).

## Export — three artifacts (same standard as the other forges)
A) THE DATA FILE —
   TOME / CONSUMABLE → forge_items_01.ts, placed NEXT TO itemCatalog.ts
   (server/src/data/) so the relative import is always right:
     import type { CatalogItem } from './itemCatalog';
     export const FORGE_ITEMS_01: CatalogItem[] = [ { ... }, ];
   CHARM → forge_charms_01.ts:
     import type { FrontierCharmDefinition } from '@shared/contracts/gameplay/frontier-items';
     export const FORGE_CHARMS_01: readonly FrontierCharmDefinition[] = [ { ... }, ];
   Line 1 of each: // generated by Item & Tome Forge · contract 2026-10-29 · REVIEW BEFORE MERGE
B) THE SEAM CHECKLIST — copyable text, NOT a code diff: the seams span
   server, client and lead-owned shared contracts, so where each lands is
   an engine decision. One row per seam, each naming the file and what
   breaks WITHOUT it:
   1. server/src/data/itemCatalog.ts — the entry itself, imported/spread
      next to ITEM_CATALOG; missing = the item does not exist server-side.
   2. client .../inventory/InventoryGridManager.ts — FALLBACK_ITEM_CATALOG
      must mirror the entry; test/shared/frontier-items.test.ts FAILS on a
      mismatch (the two catalogs are held in step by that test, not by hand).
   3. client .../gas/GASBridge.ts — PICKUP_MAP entry (only for items that
      cast or equip); missing = the item shows in the inventory and does
      nothing on use.
   4. client/src/2-systems/render/ui/ItemIconAtlas.ts — the id list;
      missing = no icon silhouette drawn in the atlas.
   5. CHARM ONLY: packages/shared-contracts .../frontier-items.ts is
      LEAD-ONLY (AGENTS.md §9) — hand it to the lead, plus the charm's home
      zone in frontier-zone-loot.ts; missing = the charm has nowhere to drop.
   Label: "the five places an item must land to be REAL — your agent
   applies them; shared-contracts goes to the lead."
C) THE JSON + the id verification checklist (existing pattern: unknown ids
   dotted-underlined, one copyable list for the agent).

The form, the frozen JSON and artifact A must all come from ONE object,
never re-serialized separately.

## Embedded rosters (snapshot 2026-10-29; regenerate via `npm run rosters`
→ docs/AI_STUDIO_ROSTERS.md and re-paste when engine tables change — the
app must not maintain its own lists)
const ROSTERS = {
  tomes: ['tome_arcane_volley', 'tome_crash_zoom', 'tome_curse_of_one',
    'tome_cursed_bait', 'tome_cursed_coconut', 'tome_distress_rocket',
    'tome_earth_shatter', 'tome_ego_banner', 'tome_fireball',
    'tome_frost_nova', 'tome_hallucinogenic_spore', 'tome_herd_rodeo',
    'tome_it_follows', 'tome_laser_bolt', 'tome_mirrored_dimension',
    'tome_nature_bloom', 'tome_poison_seed', 'tome_ragdoll_slip',
    'tome_root_grasp', 'tome_shadow_clone', 'tome_snowstorm',
    'tome_soul_tether', 'tome_spirit_walk', 'tome_storm', 'tome_void_rift',
    'tome_voodoo_radio'],
  charms: ['charm_hunters_tooth', 'charm_pilgrims_mark',
    'charm_black_iron_fragment', 'charm_ashen_heart', 'charm_fortune_seal',
    'charm_martyrs_token', 'charm_hollow_eye', 'charm_ancient_sigil',
    'charm_crownspire_signet', 'charm_titan_bulwark', 'charm_wayfarers_mark'],
  // Full item ids (154 catalog + 29 frontier): paste the two item blocks
  // from docs/AI_STUDIO_ROSTERS.md when wanted; until then non-tome/charm
  // ids stay dotted-underlined "unverified" (same as Quest Forge).
};
<<<APP4-PROMPT-END>>>
````

---

## 3. How a session actually runs (the WC3 feeling)

1. You open Prop & FX Forge. *"A bleeding palm tree, taller than a player,
   with two hanging red orbs that float."*
2. Preview shows it at human scale, trunk on the ground, orbs bobbing. You
   drag the light checkbox on. Validation is all green.
3. Copy TypeScript block. Open a chat with your coding agent:
   > New prop from the Forge. Save the attached file as
   > `client/src/assets/prefabs/forge_tropical_01.ts` and apply the
   > registration diff from artifact B (import + spread into
   > `BUILTIN_PREFABS`). Then `npm run type-check` + the prefab tests.
   > Report gates as usual.
4. The agent does the wiring (that part is *not* data — registration is code,
   and it belongs to the agent). Your Co-Lead brain reviews the agent's report
   exactly like any other task, including the mutation-check bar.

Weapons run the same way with one twist: artifact B is a *registration note*
rather than a diff, because presets are added through
`weaponSystem.registerDefinitions(...)` — a call, not an import. The agent
who wires it decides *where* that call lives (the `ProjectConfig.weapons`
path is the docblock's own answer), and the App 3 checklist (pickup prefab,
server catalog, silhouette case) rides along so the agent cannot ship a
weapon that exists on one side only.

Ten props in an evening, without a single agent round-trip spent on *shape* —
the app already guaranteed the shape. The agents only pay for wiring.

---

## 4. The handoff template (paste with every export)

```text
Content from the Forge (app: <Prop&FX | Quest&Script | Weapon>, contract 2026-10-28).

TARGET:   register the attached <prop | effect preset | quest | weapon> data,
          unchanged.
IN-SCOPE: the artifact-A file at its named path, + for props the two-line
          registration diff in client/src/assets/prefabs/index.ts; for
          weapons the ONE registerDefinitions() call site the engine already
          owns. Nothing else.
TRAPS:    data-only — do not "improve" the JSON. If a field looks wrong,
          report it, do not fix it silently (single source of truth:
          PrefabSystem.toSpawnDef owns prefab→render; WEAPON_PRESETS in
          shared-contracts is lead-owned — a new weapon goes through
          registerDefinitions, NOT into the shared table). For weapons,
          walk the Forge's checklist: pickup prefab exists? server catalog
          id registered? silhouette case present, or does it draw as a
          grey box?
ACCEPTANCE: npm run type-check clean · npx vitest run --config
          test/vitest.config.ts <touched prefab/quest/weapon tests> green ·
          report lists every id the data references and whether it exists in
          the engine · for weapons: one line naming where the
          registerDefinitions call landed.
```

That template already encodes your doctrine, so even a cheap agent cannot
drift off-scope.

---

## 5. Context-pack maintenance — the one honest chore

The embedded contracts were extracted on **2026-10-28** from:

| Rule | Source of truth |
|---|---|
| prefab + compositeMesh + collider shapes | `client/src/2-systems/gameplay/systems/spawning/PrefabSystem.ts` (`CompositeMeshPart` L94, `PrefabDefinition` L411) |
| part animation values `wiggle/float/none` | same file, L100 |
| prefab registration point (import + spread) | `client/src/assets/prefabs/index.ts` (L67 import, L172 spread into `BUILTIN_PREFABS`) |
| light component data shape | `client/src/assets/prefabs/tropical_horror_prefabs.ts` (real entries) |
| VFX preset shape + burst/stream archetypes | `client/src/2-systems/gameplay/systems/rendering/VFXMaker.ts` (`ParticleEmitterConfig` L13, `VFX_PRESETS` L84) |
| quest contract, objective union, reward fields | `packages/shared-contracts/src/gameplay/quest-contracts.ts` |
| GameplayCommand vocabulary | `server/src/gameplay/GameplayCommands.ts` |
| weapon definition, fireMode/triggerMode/charge axes | `packages/shared-contracts/src/gameplay/weapons.ts` (`WeaponDefinition` L36, `WEAPON_PRESETS` L118+) |
| preset-registration seam | `client/src/2-systems/gameplay/systems/combat/WeaponSystem.ts` (`registerDefinitions` L401, docblock names `ProjectConfig.weapons`) |
| viewmodel silhouette authority | `client/src/2-systems/gameplay/game/WeaponViewModelFactory.ts` (`resolveWeaponSilhouetteClass` L133) |
| structural material style (preview fidelity) | `client/src/assets/models/shared.ts` (Lambert + flatShading) |

When you change one of those files in a way that changes a *shape* (new field,
new union member), re-open the matching app prompt in AI Studio and paste the
fresh snippet over the old one — or simpler: ask your coding agent *"diff the
contract in docs/AI_STUDIO_CONTENT_FORGE.md §1b/§2b/§2b-App3 against the
current source and update the prompt blocks"*, and let the Co-Lead brain
review that report. The provenance table is what makes that a five-minute job
instead of a guess.

**New weapon keys:** when the roster itself grows (a real new preset lands in
`WEAPON_PRESETS`), App 3's baked-in roster list in its validator and feel
panel is now stale — update the prompt's reference roster in the same change.

---

## 6. What these apps must never become

Say this out loud to the app-builder prompt if you ever extend it — it is your
doctrine in one line each:

- **No second owner of a mapping.** The preview mirrors `toSpawnDef`; it does
  not become the renderer. If preview and engine disagree, the ENGINE is right.
- **No invented vocabulary.** Unknown command / objective kind / part type =
  hard error. (The black-hole-classifier lesson: a fallback that swallows the
  unknown is not a fallback.)
- **No silent repairs without a list.** The app may clamp and nudge, but every
  repair is a visible row. (A field that lies is worse than no field.)
- **No engine code out of the export button.** Data in, data out. Wiring is
  the agent's job, and the agent's report still goes through the gate.

---

## 7. Refinement Round 1 — checkpoint review (2026-10-28)

Both apps were built and returned a checkpoint describing what they enforce.
Compared against the engine source, the builds are faithful to the ORIGINAL
prompts — but three of the original prompts' own claims turned out wrong or
stale against the real tree, and both apps still export "the entry" rather than
the three artifacts. That is what these two correction rounds fix. Each prompt
is self-contained: paste it into the existing app's build/chat (both markers).

What the checkpoint showed vs. reality (verified this session):

| Claim in the built apps | Engine says |
|---|---|
| quest id hard-requires `quest_` prefix | `QuestId` is opaque; roster mixes `frontier_*` + one `quest_*` |
| tier must be `>= 1` | every real ladder rung starts at `tier: 0` |
| SCRIPT: "the engine exposes this exact vocabulary" (5 triggers) | **no script runtime exists**; none of the 5 triggers exists (waypoint_discovered is a network event only) |
| SCRIPT: exactly 9 commands | real `GameplayCommand` union has **15** (mount_* ×4, chat_send added) |
| PROP key hard-requires `prop_` prefix | roster mixes `prop_wooden_fence_post` with `rock_large`, `tree_dead` |
| Export = entry block + .json (both apps) | the standard is three artifacts (§1 / §2b) |

### <a id="r1"></a>7a. Refinement prompt — PROP & FX FORGE

````
<<<APP1-REFINE-BEGIN>>>
CORRECTION ROUND for the existing "Prop & FX Forge" app — apply ONLY the
changes below; every panel, preview behaviour and validator row not named
here stays exactly as built. Contract source: the engine repo, verified
2026-10-28. Keep the designer-first tone everywhere.

## 1. EXPORT — upgrade to three artifacts (the core requirement)
The current export emits only an entry block ('prop_x': { ... }) plus a .json
download. That is not "directly understood by the engine". Export must produce
THREE clearly separated artifacts, each with its own copy button:

A) THE DATA FILE — a COMPLETE TypeScript file, filename forge_<family>_01.ts
   (family = selected family slug, snake_case):
     import type { PrefabDefinition } from '@engine/2-systems/gameplay/systems/spawning/PrefabSystem';
     export const FORGE_<FAMILY>_PREFABS: Record<string, PrefabDefinition> = {
       'prop_jungle_idol_cursed': { ...exactly the validated object... },
     };
   Line 1 comment:
     // generated by Prop & FX Forge · contract 2026-10-28 · REVIEW BEFORE MERGE
   Const name rule: 'FORGE_' + FAMILY_UPPER_SNAKE + '_PREFABS'
   (e.g. family 'tropical_horror' -> FORGE_TROPICAL_HORROR_PREFABS).
   Use the @engine/* alias exactly as shown — the assets folder imports via
   aliases, not relative paths out of itself.

B) THE REGISTRATION DIFF — a copyable before/after patch for
   client/src/assets/prefabs/index.ts (the ONE file that registers prefabs,
   import block ~line 67, spread into BUILTIN_PREFABS ~line 172):
     + import { FORGE_<FAMILY>_PREFABS } from './forge_<family>_01';
     + ...FORGE_<FAMILY>_PREFABS,
   Label: "the only code the engine needs — apply both lines."

C) THE JSON — the raw validated data (keep the existing download).

The preview, the JSON view and artifact A must all be generated from ONE
object, never re-serialized separately.

## 2. Key rule correction — prefix is a HINT, not a gate
HARD rule stays: key must be snake_case. The 'prop_' prefix must NOT reject:
the engine's real registry mixes prefixed and bare keys ('prop_wooden_fence_post'
next to 'rock_large', 'tree_dead', 'castle_wall'), and the engine itself only
validates that entityType is non-empty. Change the prefix row from error to
style-hint: "prefix 'prop_' recommended — your call."

## 3. entityType is a real choice — add a visible row
Real prefabs use two values: 'Prefab_Prop' (freestanding objects) and
'Prefab_Structure' (walls, buildings, towers, bridges, temple pieces).
Add an entityType dropdown, default 'Prefab_Prop', auto-suggest
'Prefab_Structure' when the description reads as a building/structure, and
show the chosen value as a validator row. Never emit an empty entityType —
the engine rejects it with "Missing entityType".

## 4. Everything else stays
1.7 m mannequin, ground rule + Snap to Ground, transparent auto-repair list,
scale sanity checks, BURST/STREAM classification, opt-in flickering lights,
part animations, wireframe/collider overlays — all unchanged.
<<<APP1-REFINE-END>>>
````

### <a id="r2"></a>7b. Refinement prompt — QUEST & SCRIPT FORGE

````
<<<APP2-REFINE-BEGIN>>>
CORRECTION ROUND for the existing "Quest & Script Forge" app — apply ONLY the
changes below; all other panels, presets, validation rows and the layout stay
as built. Contract source: the engine repo, verified 2026-10-28. Keep the
designer-first tone.

## 1. tier: integer >= 0, not >= 1 (hard-error fix)
Every real engine ladder starts at tier 0 (frontier_kill_50 tier 0, up to
tier 3 at the top). tier 0 = the entry rung; a quest of tier n becomes
available once tier n-1 has been CLAIMED, not merely started. Change the rule
to integer >= 0. The chain rule stays: in a chains=true multi-quest chain,
tiers must be strictly increasing.

## 2. id: snake_case HARD, "quest_" prefix only a hint
The engine treats QuestId as opaque ("Content-owned; the system treats it as
opaque"). The real roster mixes: frontier_kill_50, frontier_daily_smith,
frontier_meet_the_king, frontier_supply_the_caravan … and exactly one
quest_skyclasp_ascent. Do NOT reject an id without the 'quest_' prefix —
show a style-hint row instead.

## 3. Mirror the engine's own registration refusals (four NEW rows)
registerQuest/registerAll refuses these at load with a console.error — the
app must catch them BEFORE an agent does:
- duplicate id against ROSTERS.questIds (roster below) → HARD ERROR, text:
  "two quests sharing an id would share one progress map — the engine refuses
  the second one at registration and silently accepts fewer quests than
  written."
- objectives.length === 0 → HARD: "would complete on acceptance."
- required not finite, or <= 0 → HARD.
- visit with npcId empty OR WHITESPACE-ONLY → HARD (a type check misses
  whitespace; the engine trims and refuses the quest).

## 4. Command vocabulary: the real union has 15 commands, not 9
Replace the SCRIPT vocabulary with the engine's actual GameplayCommand union:
weapon_equip, weapon_reload, player_shoot, use_ability, quest_accept,
quest_claim, quest_visit, waypoint_discover, waypoint_teleport,
mount_summon, mount_dismiss, mount_gear_equip, mount_gear_unequip,
chat_send, debug_set_status_movement (the debug one ONLY behind the debug
toggle). Everything else remains a hard error.

## 5. SCRIPT tab — honest re-scope to DESIGN DRAFT (read twice)
Verified against the tree 2026-10-28: the engine has NO script runtime. There
is no WHEN→THEN composition system, and NONE of the five triggers
(player_enters_ring, player_speaks_to, quest_claimed, waypoint_discovered,
day_rollover) exists as script vocabulary — waypoint_discovered exists only as
a server→client network event, and the nearest seam is trigger volumes
emitting named events (BlockoutTriggerRuntimeSystem). The app must stop
claiming "the engine exposes these triggers". Instead:
- Rename the tab "SCRIPT (design draft)".
- WHEN triggers are labelled PROPOSED — designer wishes, not engine vocabulary.
- THEN commands keep the label "engine command vocabulary (real — list from §4)".
- The WHEN→THEN table stays; it is a thinking tool.
- The script export becomes its OWN artifact with header:
    // design draft · NO engine script runtime · do NOT merge as engine data
- The quest data export (artifact A below) is unaffected and stays mergeable.

## 6. ID checklist → embedded rosters with engine-accurate severity
Embed this roster object (snapshot 2026-10-28; the repo regenerates it via
`npm run rosters` → docs/AI_STUDIO_ROSTERS.md — when the engine tables change,
that file is re-pasted here; the app must not maintain its own lists):

const ROSTERS = {
  questIds: ['frontier_kill_50', 'frontier_kill_500', 'frontier_kill_1000', 'frontier_kill_mid_1000', 'frontier_daily_smith', 'quest_skyclasp_ascent', 'frontier_meet_the_king', 'frontier_supply_the_caravan', 'frontier_guard_introduction', 'frontier_merchant_supplies'],
  npcIds: ['npc_sunwell_bounty_board', 'npc_sunwell_smith', 'npc_castle_king', 'skyclasp_warden', 'npc_castle_guard', 'npc_sunwell_merchant'],
  waypointIds: ['waypoint_skyclasp_sunspire', 'waypoint_crownspire_citadel', 'waypoint_willowmere', 'waypoint_emberfall', 'waypoint_greenford', 'waypoint_verdant_hollow', 'waypoint_bergkloster', 'waypoint_elder_reach', 'waypoint_grey_harbour'],
  enemyFamiliesClient: ['decay-husk', 'canopy-stalker', 'rot-mask'],
  enemyFamiliesServer: ['pack_common_low', 'pack_common_mid', 'pack_common_high', 'pack_elite'],
  resourceIds: ['castle_stone', 'plant_x'],
  // itemIds: paste the two item blocks from docs/AI_STUDIO_ROSTERS.md when
  // wanted; until then item ids stay dotted-underlined "unverified".
};

Severity per field, mirroring how the engine actually fails (these four are
NOT equally bad — say so in the rows):
- giverNpcId or visit npcId unknown → "visit against an unknown NPC never
  credits — the quest can never be finished." (the session validates the
  player's position against the NPC table)
- resourceId unknown → HARSHEST: "nothing in the engine credits this id —
  the quest is unfinishable as written." (known credited ids: plant_x,
  castle_stone)
- enemyFamily unknown → WEAKER, different failure: "in neither vocabulary —
  the engine warns at load and counts ANY mob, so this objective will not
  filter. Pick from the lists or set null explicitly." null is the valid
  THIRD vocabulary: 'counts everything', by design.
- waypoint id unknown → "discover/teleport will never validate."
- reward itemId unknown → "claim will be refused with item-grant-failed —
  caught late; catch it here."
- duplicate quest id → HARD ERROR (see §3).
Never auto-connect an unknown id to a "similar" one (unchanged).

## 7. Export — three artifacts (same standard as Prop & FX Forge)
A) THE DATA FILE — complete file forge_quests_01.ts:
     import type { QuestDefinition } from '@shared/contracts/gameplay/quest-contracts';
     export const FORGE_QUESTS_01: readonly QuestDefinition[] = [
       { ...validated definition... },
     ];
   Line 1 comment:
     // generated by Quest & Script Forge · contract 2026-10-28 · ids checked vs roster 2026-10-28
   An ARRAY, not a record — matches how the engine's own quest tables export
   (FRONTIER_QUESTS: readonly QuestDefinition[]).

B) THE REGISTRATION NOTE — copyable text, NOT a code diff, because quests are
   added through a CALL and the shared content file is lead-owned:
   "Wire through the engine's supported seam: registerAll(FORGE_QUESTS_01) /
    registerQuest(def) — bulk registration refuses duplicates, empty
    objectives and non-positive required counts, and REPORTS the accepted
    count (compare it to the number of quests written!). Where the call site
    lives is an engine decision — hand this to your agent. NEVER paste into
    packages/shared-contracts/src/gameplay/frontier-quests.ts: shared-contracts
    is lead-owned (AGENTS.md §9)."

C) THE JSON + the verified/unverified id checklist (existing download stays).

The frozen JSON view, the validation rows and artifact A must all come from
ONE object, never re-serialized separately.
<<<APP2-REFINE-END>>>
````

### <a id="r3"></a>7c. Refinement prompt — PROP & FX FORGE round 2: part editing + real colliders

Requested after round 1: existing props must be re-editable part by part
(position/scale per component), and colliders must fit the model instead of
being one big box. Contract facts below are verified against the engine
source 2026-10-28 (`CompositeMeshPart`, `PrefabColliderDefinition`,
`ObjectCreatorSystem`, `CollisionVisualizer`, `PrefabPlacementSystem`).

````
<<<APP1-REFINE2-BEGIN>>>
CORRECTION/FEATURE ROUND 2 for the existing "Prop & FX Forge" app — apply
ONLY the changes below; every panel, preview behaviour, validator row and
the three-artifact export from round 1 stay exactly as built. Contract
source: the engine repo, verified 2026-10-28. Keep the designer-first tone.

## 0. The engine contract facts this round is built on (embed, authoritative)
A composite part is EXACTLY this object — no other field exists:
  { "type": "box"|"sphere"|"cylinder"|"cone",
    "color": "<css hex>",
    "scale":  [x, y, z],      // meters
    "position": [x, y, z],    // meters
    "animation"?: "wiggle"|"float"|"none" }
There is NO per-part rotation field, and NO per-part pivot.

A prefab has at most ONE collider, and it is EXACTLY:
  "collider": { "shape": "box"|"sphere"|"capsule",
                "size": { width, height, depth }        // box
                       | { radius }                     // sphere
                       | { capsuleRadius, capsuleHeight }, // capsule
                "isStatic"?: boolean }
Engine conventions (verified — mirror them, never fight them):
- The physics body is built from the ENTITY POSITION and the collider SIZE
  only. There is NO offset field in the prefab contract, and the engine
  never reads one — emitting an offset would only make the debug
  visualizer draw a volume that is not the real physics volume. NEVER emit
  an offset.
- The collider is CENTERED on the entity origin. The editor normalizes a
  placed prop so its visual BOTTOM sits on the ground pivot, so a centered
  collider dips half its height below ground. That is the engine-wide
  convention (every library prefab works this way) — the app must SHOW it
  honestly in the wireframe, not hide it.

## 1. LOAD & RE-EDIT an existing prop (new "Load prop" button)
- Accept ANY of the three forms the export produces: the complete .ts file
  (import line + const + record), a bare entry ('prop_x': { ... }), or raw
  JSON of one object. Paste into a load textarea, click Load.
- The parser fills the viewport, the parts list, the collider section, the
  name/entityType/color fields and every validator row from the parsed
  object. The key becomes editable; collision rules from round 1 apply to
  the edited key.
- UNKNOWN FIELDS ARE NEVER SILENTLY DROPPED (hard rule): any field outside
  the contract above is kept in a "_designNotes" object inside the loaded
  state, listed in a visible row per field ("unknown field 'rotation' — not
  in the engine contract; preserved in _designNotes"), and re-emitted in
  the export as a _designNotes comment block so nothing the designer wrote
  is lost. Silent deletion = the app is lying about what it holds.
- ROUND-TRIP ROW: after loading, compute a deep compare of the loaded
  object vs an immediate re-export (ignoring _designNotes). Show one row:
  "round-trip: identical" (green) or the exact list of differences (red).
  Load → export without touching anything must be identical.

## 2. PART EDITING (per-component position/scale, the core of this round)
- Parts list panel beside/below the viewport: one row per part — type icon,
  color swatch, short label ("box · #4c2f1c · 1.8×0.4×2.4"). Click the row
  OR the mesh in the viewport to select; selected part gets a highlight.
- Part editor (opens on selection), all fields live-bound to the viewport:
  - type dropdown (box/sphere/cylinder/cone — hard union)
  - color picker (css hex, existing validator row stays)
  - position X/Y/Z number inputs in METERS with +/- 0.05 nudge buttons
  - scale X/Y/Z number inputs in METERS with +/- 0.05 nudge buttons,
    clamped by the existing scale sanity rules (0.02..8.0 m, warn > 4.0)
  - animation dropdown: none / wiggle / float
  - ROTATION X/Y/Z: allowed ONLY as a viewport visual helper (three.js
    meshes can rotate locally). Permanent small note on the inputs:
    "rotation is a design wish — the engine contract has no per-part
    rotation and ignores it." Any part with a non-zero rotation shows a
    validator row: "rotation not engine data — kept in _designNotes; ask
    your agent if the angled mesh must really ship." The prefab object
    itself NEVER receives a rotation field.
- Row actions: duplicate part, delete part, move up/down (array order =
  authoring order; keep it stable).
- Prop-level bounds row, updating live: "model bounds: W × H × D m ·
  bottom at y …" computed from all parts (each part's half extent is
  scale/2 per axis for all four shapes).

## 3. COLLIDER — shape picker + FIT TO MODEL (no more one giant box)
- Collider section: shape dropdown (box / sphere / capsule — the hard
  union), the matching size fields for the chosen shape, isStatic toggle
  (default off, matching the library), live wireframe overlay in the
  viewport using the SAME geometry conventions as the engine's own
  collision visualizer (BoxGeometry / SphereGeometry /
  CapsuleGeometry(radius, capsuleHeight) where capsuleHeight is the middle
  cylinder length), drawn CENTERED ON THE ORIGIN exactly like physics does
  — if half of it dips below the ground line, the designer sees that, and
  a caption explains the convention (see §0).
- "FIT TO MODEL" button: computes the tight part-union bounds (half extent
  = scale/2 per axis) and fills the chosen shape:
  - box: width = tight X extent, depth = tight Z extent, height = full
    visual height × 2 — because the collider is centered on a ground
    pivot, height 2H is what covers the whole visual (top at H, bottom
    at -H). Show a second one-click variant "fit half height" (height = H,
    top at H/2) with the note "matches how most library props do it".
  - sphere: radius = max distance from the origin to any part corner;
    center stays at the origin (no offset exists — see §0).
  - capsule: capsuleRadius = max horizontal distance of any part corner
    from the Y axis; capsuleHeight = full visual height - 2×capsuleRadius
    (clamped to >= 0.01; the app must explain that CapsuleGeometry's
    height is the MIDDLE SECTION, so radius caps add on top).
- Fit quality rows, always visible after a fit:
  - "collider width vs visual width: 104%" (green within 90–125%),
    WARN outside: ">125% — players hit an invisible wall 0.6 m before the
    visual" / "<90% — players can walk 0.3 m into the visual".
  - "collider top vs visual top: … m" same treatment.
  - Capsule/sphere on a strongly box-like prop (aspect ratio > 2.5): info
    row "a box fits this shape better".
  - Collider bottom below the ground line: one info row explaining the
    centered-on-pivot convention with a "show me" highlight of the
    underground half — never a silent accept, never a fake fix (no offset
    exists to fix it with).

## 4. Everything else stays
Round-1 behaviour unchanged: three-artifact export (the .ts file keeps its
shape; _designNotes travels as a trailing comment block, never inside the
prefab object), prefix-as-hint, entityType dropdown, 1.7 m mannequin,
ground rule + Snap to Ground, transparent auto-repair list, scale sanity,
BURST/STREAM effect classification, opt-in flickering lights, part
animations, wireframe/collider overlays (the collider overlay is REPLACED
by the shape-aware one from §3).
<<<APP1-REFINE2-END>>>
````

### <a id="r3-engine"></a>7d. Optional engine wishes surfaced by round 2 (docs only — not part of the app)

Two gaps the app now carries as `_designNotes` wishes; each becomes a small
engine work order only if real content needs them:

1. **Per-part rotation.** `CompositeMeshPart` (`PrefabSystem.ts:94`) has no
   rotation; the composite builder would need `rotation?: readonly
   [number, number, number]` applied where parts become meshes. Until then:
   compose angled looks from position/scale, or ship the wish as a note.
2. **Collider offset.** The component layer's debug visualizer reads
   `collider.offset` (`CollisionVisualizer.ts:115`), but
   `ObjectCreatorSystem` builds the physics body from position + size only
   and never reads it — and `biome_props_prefabs.ts:39-47` documents that
   emitting the offset makes the debug box LIE about the physics volume.
   A real offset feature therefore has to teach `ObjectCreatorSystem` to
   read it FIRST, then add `offset?` to `PrefabColliderDefinition`. Order
   matters: visualizer-only offset = the silent-shape bug in §3 of AGENTS.md.

### <a id="r4"></a>7e. Checkpoint review round — 2026-10-28, all three apps built

All three checkpoints were compared against the specs and the engine
source. App 1 matches round 1 in full (three artifacts, prefix-hint,
entityType dropdown, single-object guarantee) — next for it is round 2
(§7c). App 2 matches every correction (tier 0, opaque id, 4 refusal rows,
15 commands, design-draft re-scope, roster severities, three artifacts).
App 3 matches the fixed roster rule (48 keys, NEW KEY flag, no auto
suffix). Two findings remain, one per app — both from OUR prompts rather
than the builds:

1. **App 3 bakes a fragile import path** (our §2b): artifact A emits
   `from '../../packages/shared-contracts/src/gameplay/weapons'`, which
   only resolves if the file sits exactly one level under `client/src`.
   The engine's own client import is the alias — `WeaponContracts.ts:7`
   re-exports from `'@shared/contracts'`.
2. **App 3 invented an HP class table** (beyond our spec): Scout 75 /
   Standard 100 / Armored 150 / Juggernaut 250 / Boss 600. The engine has
   NO HP-class vocabulary; measured prefab HPs run **30–300** across the
   library (2026-10-28). Fine as tuning targets, a lie if shown as engine
   data.
3. **App 2: verify one line before trusting artifact A** — the checkpoint
   describes the export but never mentions the `import type` line our spec
   requires. Check the copied file's line 2; if missing, paste 7e-B.

#### 7e-A. Refinement prompt — WEAPON FORGE (paste now)

````
<<<APP3-REFINE-BEGIN>>>
TWO SMALL CORRECTIONS to the existing "Weapon Forge" app — apply ONLY these
two changes; everything else stays exactly as built.

## 1. Artifact A import — use the engine alias, not a relative path
Change the generated import line in the data file to EXACTLY:
    import type { WeaponDefinition } from '@shared/contracts';
This is the engine's own import (the client's WeaponContracts shell
re-exports the type from '@shared/contracts'). The previous relative path
('../../packages/shared-contracts/src/gameplay/weapons') only resolves from
one specific folder depth and breaks the moment the file lands in
client/src/assets/ — the alias works from anywhere in the client.

## 2. The HP class table must say what it is
The Feel Chart's enemy classes (Scout/Standard/Armored/Juggernaut/Boss)
are designer-made reference targets, NOT engine data — the engine has no
HP-class vocabulary. Label the table: "reference targets — designer-made;
real engine enemies run roughly 30–250 HP (measured from the prefab
library, 2026-10-28)". Do not present the classes as archetypes, and keep
the adjustable custom-health input as the primary Shots-to-kill control.
<<<APP3-REFINE-END>>>
````

#### 7e-B. Conditional snippet — QUEST FORGE (only if artifact A lacks the import)

Check the copied `forge_quests_01.ts`: if line 2 is NOT the import, paste
this one line into the app chat:

````
<<<APP2-IMPORT-FIX>>>
Artifact A of forge_quests_01.ts must begin with this import as line 2
(after the generated-by header), so the file compiles standalone:
    import type { QuestDefinition } from '@shared/contracts/gameplay/quest-contracts';
Apply ONLY this addition; everything else stays as built.
<<<APP2-IMPORT-FIX-END>>>
````

### <a id="next"></a>7f. Nächste AI-Studio-Sitzung — die einzige offene To-do-Liste

Stand 2026-10-28/29: alle drei Apps gebaut und treu; hier steht **alles,
was noch offen ist**, in Reihenfolge — ersetzt das Scrollen im Chat.

1. **App 1 (Prop & FX Forge)** → §7c-Block pasten
   (`<<<APP1-REFINE2-BEGIN>>>`, Part-Editor + Collider-Fit). Danach Abnahme:
   - [ ] "Load prop" lädt einen alten Export zurück
   - [ ] Part anklicken → XYZ-Inputs drehen das Teil live im Viewport
   - [ ] Rotation dreht nur die Preview; das exportierte Objekt hat KEIN
         `rotation`-Feld
   - [ ] Collider-Dropdown: box / sphere / capsule
   - [ ] "FIT TO MODEL" füllt Zahlen, Wireframe sitzt (halb unter dem Boden
         = Engine-Konvention, sichtbar mit Caption)
   - [ ] Round-Trip-Row grün nach Load → Export ohne Änderung

2. **App 3 (Weapon Forge)** → §7e-A-Block pasten
   (`<<<APP3-REFINE-BEGIN>>>` in §7e-A — **nicht** den alten Build-Block
   aus §2b!). Danach Abnahme:
   - [ ] ID-Dropdown zeigt die echten 48 Keys (`warHammer`,
         `jungleCrossbow` …), kein `bow`
   - [ ] Neue ID (z.B. `railgun`) → "NEW KEY"-Flag, kein stiller Suffix
   - [ ] Exportierte `.ts` beginnt mit
         `import type { WeaponDefinition } from '@shared/contracts';`
   - [ ] Feel-Chart-HP-Klasse trägt das "designer-made" Label

3. **App 2 (Quest & Script Forge)** → nur prüfen: eine Quest exportieren.
   - [ ] `forge_quests_01.ts` Zeile 2 =
         `import type { QuestDefinition } from '@shared/contracts/gameplay/quest-contracts';`
   Fehlt die Zeile → §7e-B pasten (eine Zeile). Sonst nichts tun.

Wenn ein Punkt fehlt: zweiter Durchlauf mit **nur** dem fehlenden Punkt —
App-Builder vergessen bei langen Prompts gern das letzte Drittel.
