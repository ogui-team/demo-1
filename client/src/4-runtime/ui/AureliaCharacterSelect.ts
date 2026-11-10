import {
  DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID,
  cloneTropicalHorrorArchetypeAppearance,
  getTropicalHorrorArchetype,
  persistTropicalHorrorArchetypeSelection,
  resolveTropicalHorrorArchetypeId,
  type TropicalHorrorArchetypeId,
} from '../../2-systems/ArchetypeDefinitions';
import type { MenuIdentitySystem } from './MenuIdentitySystem';
import { AureliaAttributeAllocator, isFrontierCharacterLocked, loadFrontierCharacterProfile } from './AureliaAttributeAllocator';
import {
  CHARACTER_APPEARANCE_PATHS,
  FRONTIER_ARCHETYPE_IDS,
  FRONTIER_ARCHETYPES,
  applyCharacterSilhouette,
  frontierArchetypeForTropical,
  tropicalArchetypeForFrontier,
  type FrontierArchetypeDefinition,
  type FrontierArchetypeId,
  type ICharacterProfile,
} from '../../2-systems/gameplay/systems/frontier/FrontierContracts';
import { AVATAR_MODEL_VARIANTS, AVATAR_TEXTURE_STYLES, type AvatarAppearance, type AvatarModelVariant, type AvatarTextureStyle } from '../../2-systems/gameplay/game/AvatarBuilder';

/**
 * The character gate for the Frontier.
 *
 * Shown after the player picks the Frontier in the main menu and before the world
 * is generated. The player picks a class, sees the same live 3D avatar preview used by
 * the identity panel, and confirms - only then does the world build begin.
 *
 * TWO CLASS SYSTEMS, AND WHICH ONE IS WHICH
 * ----------------------------------------
 * There were two, and they were never connected:
 *
 *   A. `TropicalHorrorArchetypeId` ('basalt-guardian' | 'bone-weaver' |
 *      'shadow-stalker' | 'grave-warden') - the PRESENTATION. Appearance, HUD theme, damage
 *      flash, class title.
 *   B. `FrontierArchetypeId` ('vanguard' | 'ranger' | 'arcanist' | 'graveborn') - the CLASS.
 *      The attribute allocation, the derived stats, the starting kit, and what
 *      the server validates.
 *
 * `packages/shared-contracts/src/gameplay/frontier-archetypes.ts` records the history:
 * B is the one that survives. So:
 *
 *   - THE CLASS IS THE FRONTIER ARCHETYPE. The options carry the frontier id,
 *     the selection carries the frontier id, and the persisted sheet stores the
 *     frontier id (it always did).
 *   - THE PRESENTATION IS THE TROPICAL ARCHETYPE, reached through
 *     `tropicalArchetypeForFrontier`. The label, the blurb and the appearance
 *     come from there.
 *   - THE STATE PATHS KEEP THE TROPICAL ID. `lobby.localPlayer.archetype` and
 *     `player.local.archetype` are read by `DriftBombLocalController`,
 *     `MultiplayerRuntimeCoordinator`, `GameModeManager`, `PlayerStats` and
 *     `PlayerState`, and every one of them calls `getTropicalHorrorArchetype`
 *     on what it finds there. Writing the frontier id into those paths would
 *     leave all five reading a class that does not exist - the readers resolve
 *     with `resolveTropicalHorrorArchetypeId(...) ?? DEFAULT`, so a frontier id
 *     would silently become the default class.
 *
 * The conversion between the two families lives in shared-contracts, once, in both
 * directions. This screen USES it. It does not re-implement it and it does not cast one
 * family's id into the other - a cast is sound only while the two sets coincide, and a
 * fourth class in either family would make it silently wrong.
 */

const STATE_ARCHETYPE_PATH = 'lobby.localPlayer.archetype';
const STATE_PLAYER_ARCHETYPE_PATH = 'player.local.archetype';
const STATE_PLAYERS_ARCHETYPE_PATH = 'players.local.archetype';

/**
 * The two appearance paths, taken from the shared list rather than re-spelled.
 *
 * The menu writes the character's silhouette to these same paths before the launch, and
 * it took them from `applyCharacterSilhouette`'s own list. Two independent string
 * literals for one path is exactly how the gender ended up erased on the way into the
 * world - the menu merged into one pair, the gate replaced a different pair, and neither
 * noticed. One definition, referenced twice.
 */
const [STATE_APPEARANCE_PATH, STATE_PLAYER_APPEARANCE_PATH] = CHARACTER_APPEARANCE_PATHS;

/**
 * This screen's own memory of the last class it applied.
 *
 * A FRONTIER id - the class. The tropical id lives in its own shared key
 * (`TROPICAL_HORROR_ARCHETYPE_STORAGE_KEY`), written through
 * `persistTropicalHorrorArchetypeSelection`, because that is the key every other reader
 * of the presentation already knows about.
 */
const STORAGE_KEY = 'aurelia.selected-character';

/**
 * Which screen the gate is showing.
 *
 * - `empty`     - the player has NO character. An empty slot, and nothing else.
 * - `creating`  - the player is building one. The class list and the sheet.
 * - `character` - a character EXISTS. It is shown, and its class is locked.
 *
 * The rule that replaced the old `confirmationOnly` flag: **the class options are locked
 * whenever a character exists.** One rule, one place - the old flag said "confirmation
 * mode" and meant two different things in two different places.
 */
type CharacterScreenMode = 'empty' | 'creating' | 'character';

/**
 * Which launch flow opened the gate.
 *
 * The hub asks for the confirmation screen (`confirmExistingCharacter: true`) and the
 * frontier launch does not, so the flag is what distinguishes them today. If a second
 * flow ever starts asking for the confirmation screen, this has to become an explicit
 * parameter - deriving a flow from "did you want to confirm" is a coincidence that will
 * not survive.
 */
type CharacterGateFlow = 'hub' | 'frontier';

export interface CharacterSelectStateStore {
  get(path: string): unknown;
  set(path: string, value: unknown): boolean | void;
}

/**
 * What the gate hands back to the launch coordinator.
 *
 * `archetypeId` is THE CLASS - the frontier id, because that is what the starting kit is
 * looked up by and what the server validates. `presentationId` is the presented id, and
 * it is `null` for a class that has no presented counterpart yet: a class the game cannot
 * present is not the same thing as a different class, and the two must not be confused.
 */
export interface AureliaCharacterSelection {
  readonly archetypeId: FrontierArchetypeId;
  readonly presentationId: TropicalHorrorArchetypeId | null;
  readonly displayName: string;
  readonly classLabel: string;
}

const STYLE = {
  // z-index must stay ABOVE the loading overlay (12000). The gate is opened while the
  // overlay is still mounted, and a lower value left the overlay swallowing every click:
  // the sheet was visible but no button responded.
  overlay: [
    'position:fixed', 'inset:0', 'z-index:13000',
    'display:none', 'align-items:flex-start', 'justify-content:flex-start',
    'background:radial-gradient(circle at 50% 35%,#1b1610 0%,#070605 72%)',
    'font-family:Georgia,serif', 'color:#e8dcc2',
    // The creator is taller than the viewport on small windows. Anchoring it at the
    // top and letting the panel overflow instead of centering it means the browser
    // scrolls the page to reveal everything below the fold - no inner scrollbar the
    // player has to hunt for.
    'padding-top:40px', 'overflow-y:auto',
    'cursor:default',
  ].join(';'),
  panel: [
    'display:flex', 'flex-direction:column', 'gap:20px', 'padding:24px 28px',
    'background:linear-gradient(180deg,rgba(20,16,11,0.97),rgba(10,8,6,0.97))',
    'border:1px solid #7a5c2e', 'border-radius:8px',
    'box-shadow:0 30px 90px rgba(0,0,0,0.8)',
    'max-width:min(1020px,94vw)', 'max-height:none',
    // Don't stretch to the viewport height: let the panel grow with its content so
    // everything is directly visible and the overlay scrolls the page instead.
    'align-self:flex-start', 'overflow:visible',
  ].join(';'),
  left: [
    'display:flex', 'flex-direction:column', 'gap:10px',
    'min-width:300px', 'width:44%',
    // No internal scroll here either: the left column (preview, build, attributes,
    // name) must not stretch to match the right column and grow its own scrollbar.
    // The whole creator grows as one column instead.
  ].join(';'),
  right: 'display:flex;flex-direction:column;gap:0;flex:1;min-width:0;min-height:0;',
  /**
   * The scrolling half of the right column. Everything that can grow lives in here -
   * description, weapon chips, the class list and the D2 character sheet.
   *
   * NO INTERNAL SCROLL. `overflow-y:auto` and `flex:1`/`min-height:0` collapsed this
   * into a fixed-size pane that hid the character sheet behind a scrollbar - the player
   * had to scroll inside the creator to see their own character. It now grows with its
   * content so every control is directly visible; the page scrolls if the whole creator
   * exceeds the viewport.
   */
  rightScroll: 'display:flex;flex-direction:column;gap:12px;padding-right:6px;overflow:visible;',
  title: 'font-size:24px;letter-spacing:6px;color:#f2d06b;',
  subtitle: 'font-size:12px;color:#9c8f74;letter-spacing:2px;',
  className: 'font-size:30px;color:#f2d06b;letter-spacing:1px;',
  classTitle: 'font-size:15px;color:#c9b98f;font-style:italic;',
  classDesc: 'font-size:13px;color:#b3a68c;line-height:1.6;',
  /**
   * Always-visible footer. `flex-shrink:0` keeps it out of the scroll region, so the
   * buttons stay reachable no matter how long the character sheet gets. The
   * `margin-top:auto` that used to live here is what silently relocated them.
   */
  actions: 'display:flex;gap:10px;padding-top:14px;flex-shrink:0;',
  button: [
    'padding:11px 18px', 'background:#5c4322', 'color:#f4e8cc',
    'border:1px solid #8a6a32', 'border-radius:4px', 'cursor:pointer',
    'font-family:Georgia,serif', 'font-size:14px', 'letter-spacing:1px',
  ].join(';'),
  /**
   * The character slot. The tile the player clicks to create a character, and the tile
   * that shows the character once there is one.
   */
  slot: [
    'display:flex', 'flex-direction:column', 'gap:4px',
    'align-items:center', 'justify-content:center', 'text-align:center',
    'width:100%', 'min-height:104px', 'padding:14px',
    'background:rgba(255,255,255,0.03)', 'border:1px solid #4a3a20',
    'border-radius:6px', 'color:#b3a68c', 'font-family:Georgia,serif',
  ].join(';'),
  /** The empty slot: dashed, because there is nothing in it yet. */
  slotEmpty: 'border:1px dashed #7a5c2e;color:#f2d06b;cursor:pointer;',
  slotName: 'font-size:17px;color:#f2d06b;letter-spacing:1px;',
  slotSub: 'font-size:11px;color:#9c8f74;letter-spacing:1px;',
  /**
   * The degraded-class notice. It exists because a class with no presented counterpart is
   * a real case, not a hypothetical one, and a screen that silently substituted a
   * different class would be the exact failure the bridge was written to prevent.
   */
  notice: [
    'padding:9px 11px', 'border:1px solid #7a5c2e', 'border-radius:4px',
    'background:rgba(242,208,107,0.08)', 'color:#e0c98a',
    'font-size:12px', 'line-height:1.5',
  ].join(';'),
  /** The "no character yet" line, shown instead of the class details. */
  emptyNote: 'font-size:13px;color:#b3a68c;line-height:1.6;',
} as const;

/**
 * The class's own definition, or null for an id this build does not know.
 *
 * The lookup goes through the id LIST and not through the table, so an id that is not a
 * class is answered with null instead of a cast's worth of confidence. `noUncheckedIndexedAccess`
 * is off in this project, so indexing the table would type as "always present" - and a
 * hand-edited save is exactly the input that would break that assumption.
 */
function frontierFor(classId: string): FrontierArchetypeDefinition | null {
  const known = FRONTIER_ARCHETYPE_IDS.find((id) => id === classId);
  if (known === undefined) return null;
  return FRONTIER_ARCHETYPES[known];
}

/**
 * Coerce a stored string to a frontier class id, or null.
 *
 * `find` rather than `includes` plus a cast: the cast would be the same "cast that is
 * only sometimes true" this whole change exists to remove.
 */
function asFrontierArchetypeId(value: string): FrontierArchetypeId | null {
  return FRONTIER_ARCHETYPE_IDS.find((id) => id === value) ?? null;
}

export class AureliaCharacterSelect {
  private root: HTMLDivElement | null = null;
  private readonly previewHost: HTMLDivElement;
  private readonly nameEl: HTMLDivElement;
  private readonly titleEl: HTMLDivElement;
  private readonly descEl: HTMLDivElement;
  private readonly weaponsEl: HTMLDivElement;
  private readonly listEl: HTMLDivElement;
  /** The character slot - empty, or the character. */
  private readonly slotEl: HTMLDivElement;
  /** The notice shown when a class has no presented counterpart. */
  private readonly noticeEl: HTMLDivElement;
  /** THE CLASS. */
  private selected: FrontierArchetypeId;
  /** THE PRESENTATION of the selected class, or null when it has none. */
  private presentationId: TropicalHorrorArchetypeId | null = null;
  /** Body color chosen by the player, synced to the appearance state paths. */
  private bodyColor: number;
  /** Accent color chosen by the player, synced to the appearance state paths. */
  private accentColor: number;
  /** Skin color chosen by the player, synced to the appearance state paths. */
  private skinColor: number;
  /** Leg color chosen by the player, synced to the appearance state paths. */
  private legColor: number;
  /** Bone color chosen by the player, synced to the appearance state paths. */
  private boneColor: number;
  /** Model variant chosen by the player, synced to the appearance state paths. */
  private modelVariant: AvatarModelVariant;
  /** Texture style chosen by the player, synced to the appearance state paths. */
  private textureStyle: AvatarTextureStyle;
  private mode: CharacterScreenMode = 'empty';
  private flow: CharacterGateFlow = 'frontier';
  private resolved = false;
  private resolve: ((selection: AureliaCharacterSelection | null) => void) | null = null;
  /**
   * The D2 attribute spender, embedded in this screen rather than shipped as a second
   * competing gate. Created eagerly so the D2 sheet is visible immediately; it is
   * disposed in `finish()` alongside the preview.
   */
  private readonly allocator: AureliaAttributeAllocator;
  /**
   * The allocator's own class row is a SECOND class picker, next to this screen's list.
   * It is wired to this screen in both directions so the two can never disagree: the list
   * drives the sheet, and the sheet drives the list. Before this, the sheet could hold
   * one class and the state paths another, and the class the server validated was
   * whichever the player happened to click last in a different control.
   */
  private allocatorWired = false;

  constructor(
    private readonly stateManager: CharacterSelectStateStore,
    private readonly identity: MenuIdentitySystem | null,
  ) {
    this.selected = this.readPersistedSelection();
    const storedAppearance = this.stateManager.get(STATE_APPEARANCE_PATH);
    const base = storedAppearance && typeof storedAppearance === 'object' ? (storedAppearance as Record<string, unknown>) : {};
    this.bodyColor = typeof base.bodyColor === 'number' ? base.bodyColor : 0x1a1a1a;
    this.accentColor = typeof base.accentColor === 'number' ? base.accentColor : 0x1f1f1f;
    this.skinColor = typeof base.skinColor === 'number' ? base.skinColor : 0xf5c89a;
    this.legColor = typeof base.legColor === 'number' ? base.legColor : 0x2a3a5a;
    this.boneColor = typeof base.boneColor === 'number' ? base.boneColor : 0xe8e0d0;
    this.modelVariant = AVATAR_MODEL_VARIANTS.includes(base.modelVariant as AvatarModelVariant)
      ? (base.modelVariant as AvatarModelVariant)
      : AVATAR_MODEL_VARIANTS[0];
    this.textureStyle = AVATAR_TEXTURE_STYLES.includes(base.textureStyle as AvatarTextureStyle)
      ? (base.textureStyle as AvatarTextureStyle)
      : AVATAR_TEXTURE_STYLES[0];
    this.previewHost = document.createElement('div');
    this.nameEl = document.createElement('div');
    this.titleEl = document.createElement('div');
    this.descEl = document.createElement('div');
    this.weaponsEl = document.createElement('div');
    this.listEl = document.createElement('div');
    this.slotEl = document.createElement('div');
    this.slotEl.className = 'aurelia-slot';
    this.noticeEl = document.createElement('div');
    // The session id is diagnostics only; the sheet's real identity is the stored
    // payload.
    this.allocator = new AureliaAttributeAllocator(
      'aurelia_character_select',
      (profile) => this.onAllocatorProfileChanged(profile),
    );
    this.allocatorWired = true;

    // The empty slot is the entry point into the creation view. Bound ONCE, here, rather
    // than per render: the slot is re-rendered on every mode change and a listener added
    // each time would accumulate.
    this.slotEl.addEventListener('click', () => {
      if (this.mode === 'empty') this.openCreation();
    });

    // A character that has already been played opens READ-ONLY, with a stated reason.
    //
    // Read from the cache the auth layer and the join path maintain, not fetched here:
    // this is a synchronous DOM constructor, and a control whose enabled state depends on
    // a request that has not answered yet is a control that flickers. The allocator
    // refuses the WRITE as well, so this is the courtesy and that is the rule.
    this.allocator.setLocked(isFrontierCharacterLocked());
  }

  /**
   * Restores the last chosen class so returning players land on the same character they
   * picked before, matching how a persistent MMO gate behaves.
   *
   * THE STATE PATH CARRIES THE PRESENTATION, so it is converted to the class through the
   * shared bridge. The screen's own key carries the class, and an older build wrote the
   * presentation there - so both are read, and the bridge decides which one is a class.
   */
  private readPersistedSelection(): FrontierArchetypeId {
    const fromState = this.stateManager.get(STATE_PLAYER_ARCHETYPE_PATH);
    const presented = resolveTropicalHorrorArchetypeId(fromState);
    if (presented !== null) {
      const classId = frontierArchetypeForTropical(presented);
      if (classId !== null) return classId;
    }
    try {
      const stored = window.localStorage?.getItem(STORAGE_KEY);
      if (typeof stored === 'string') {
        const asClass = asFrontierArchetypeId(stored);
        if (asClass !== null) return asClass;
        // An older build wrote the PRESENTATION id into this key.
        const storedPresented = resolveTropicalHorrorArchetypeId(stored);
        if (storedPresented !== null) {
          const classId = frontierArchetypeForTropical(storedPresented);
          if (classId !== null) return classId;
        }
      }
    } catch {
      // Ignore storage failures in restrictive browser contexts.
    }
    return FRONTIER_ARCHETYPE_IDS[0];
  }

  /**
   * Opens the screen and resolves once the player confirms (with their choice) or cancels
   * (null). Only the first call is honoured, so a double open cannot leave a second
   * dangling promise.
   *
   * ONE SHEET PER LAUNCH. A player who already has a committed character does not get
   * asked again: the menu's `character` screen is where a character is made or changed,
   * and a hosted frontier reads that sheet - the server was sent it at `HOST_GAME` time,
   * long before `GAME_START` arrived. Presenting the same form here would be a second
   * form for one character, and a change made in it would be committed to storage AFTER
   * the join payload was frozen, leaving the client and the server holding different
   * characters with no visible disagreement anywhere.
   *
   * So an existing sheet is ADOPTED: applied, and resolved immediately without ever
   * mounting the UI. The player still gets the class they chose, with no second form to
   * dismiss, and the server's copy is the one they get.
   */
  open(options: { confirmExistingCharacter?: boolean } = {}): Promise<AureliaCharacterSelection | null> {
    if (this.resolved) return Promise.resolve(null);
    if (typeof document === 'undefined') return Promise.resolve(null);

    const adopted = this.adoptCommittedCharacter();
    if (adopted !== null && !options.confirmExistingCharacter) {
      this.resolved = true;
      return Promise.resolve(adopted);
    }
    this.flow = options.confirmExistingCharacter === true ? 'hub' : 'frontier';
    this.mode = adopted !== null ? 'character' : 'empty';

    // A COMMITTED CHARACTER IS IMMUTABLE ON THIS SCREEN.
    //
    // The class options are locked to it, and so is the sheet: a character that already
    // exists must not be editable here, because the join payload was frozen when the
    // character was committed, and an edit made on this screen would land AFTER that -
    // the client and the server would hold different characters with nothing on screen to
    // say so.
    this.allocator.setLocked(this.mode === 'character' || isFrontierCharacterLocked());

    this.render();
    this.root!.style.display = 'flex';
    this.reclaimPointerForGate();
    // The sheet is the profile's owner, and the profile's owner is the class's
    // owner - so on a sheet that does not exist yet, the class this screen
    // remembered is pushed INTO the sheet. Without it the two would open on
    // different classes (the sheet falls back to one id, this screen to
    // another) and the class the server validated would be whichever the
    // player happened to touch last.
    this.applySelection(this.selected, { syncAllocator: this.mode !== 'character' });
    return new Promise((resolve) => {
      this.resolve = resolve;
    });
  }

  /**
   * Apply an already-committed character, or null when there is none to adopt.
   *
   * Returns null for a sheet whose archetype is not one this gate can honour, which is a
   * real case rather than a theoretical one: the profile contract and the class table are
   * separate surfaces, and a character from one is not necessarily valid in the other.
   * Falling through to the form is the correct outcome there - the player picks something
   * the gate understands instead of being rejected.
   */
  private adoptCommittedCharacter(): AureliaCharacterSelection | null {
    const profile = loadFrontierCharacterProfile();
    if (profile === null) return null;

    const selection = this.selectionFor(profile.archetypeId);
    if (selection === null) return null;

    this.selected = profile.archetypeId;
    this.presentationId = selection.presentationId;
    this.applySelection(profile.archetypeId, { syncAllocator: false });
    return selection;
  }

  /**
   * The result for a class: its id, its presentation, and the names to show.
   *
   * A class with no presented counterpart is NOT an error and NOT a different class: it
   * keeps its own id, its own label and its own blurb from the class table, and reports
   * `presentationId: null` so a caller can tell the difference between "no presentation"
   * and "some presentation".
   */
  private selectionFor(classId: FrontierArchetypeId): AureliaCharacterSelection | null {
    const frontier = frontierFor(classId);
    if (frontier === null) return null;
    const presentationId = tropicalArchetypeForFrontier(classId);
    const presentation = getTropicalHorrorArchetype(presentationId);
    return {
      archetypeId: classId,
      presentationId,
      displayName: presentationId === null ? frontier.label : presentation.displayName,
      classLabel: presentationId === null ? frontier.label : presentation.stats.classLabel,
    };
  }

  /**
   * Merge the committed character's silhouette onto the appearance paths.
   *
   * Called after every archetype write, so the class's own full-replace cannot undo it. A
   * missing or unreadable sheet is not an error: it just means the player has never
   * committed one, and the class's default body is correct.
   */
  private applyCommittedSilhouette(): void {
    const profile = this.committedProfile();
    if (profile === null) return;
    applyCharacterSilhouette(this.stateManager, profile);
  }

  /**
   * The committed sheet, or null.
   *
   * NOT memoised. It is read on every archetype click, and it can legitimately change
   * inside one of these screens - `createCharacter()` writes the allocator's sheet, which
   * may carry a different gender than the one that was there when the gate opened. A
   * cached copy would apply a silhouette the player has already replaced.
   */
  private committedProfile(): ICharacterProfile | null {
    return loadFrontierCharacterProfile();
  }

  /**
   * Takes the mouse back from gameplay so the gate is actually clickable.
   *
   * TWO independent things were hiding the cursor, and both had to go:
   *
   * 1. **Pointer lock was still engaged.** The main menu primes the lock inside the launch
   *    click (`UICompositionCoordinator.primeGameplayPointerCapture` ->
   *    `PlayController.beginPlaySessionPointerCapture`, which requests the lock without
   *    requiring the controller to be enabled). Nothing released it before this gate
   *    opened, and a locked pointer renders no cursor at all and routes every mouse event
   *    to the canvas regardless of CSS - so the buttons were visible, correctly positioned,
   *    and unclickable.
   *
   * 2. **`PlayController` sets `cursor: none` inline on `<body>`** while locked
   *    (`setGameplayCursorHidden`). `cursor` is an inherited property and this overlay is
   *    appended to `<body>`, so even after unlocking, every part of the sheet that does not
   *    declare its own cursor stayed invisible. The buttons re-declare it, which is why the
   *    cursor flickered back over them.
   *
   * The input context is still `editor` at this point (`forceMode('play')` runs later, in
   * `activateLocalGameplayInput`), which is also why `stopWheelAtGate` is needed for
   * scrolling.
   */
  private reclaimPointerForGate(): void {
    if (document.pointerLockElement) {
      document.exitPointerLock();
    }
    // `''` restores the stylesheet/inherited value; PlayController's own
    // `pointerlockchange` handler has nothing left to undo because we are no longer
    // locked.
    if (document.body) {
      document.body.style.cursor = '';
    }
  }

  /**
   * Stops the gate's wheel events before they reach the engine's global wheel handler.
   *
   * `InputManager` binds a non-passive `wheel` listener on `window` (`InputManager.ts:86`)
   * and routes it by input context. While the gate is open the context is still `editor`,
   * so a scroll over this overlay lands in `EditorController.handleWheel`, which calls
   * `e.preventDefault()` unconditionally (`EditorController.ts:409-411`) for editor-camera
   * dolly. That cancels the browser's default scroll for the whole event, so the sheet's
   * `overflow-y:auto` columns never scrolled - the only reason it appeared to work
   * sometimes was hovering a `<button>`, which routes to the UI manager instead.
   *
   * `stopPropagation` (without `preventDefault`) is exactly the right lever: the event
   * never reaches the `window` listener, so the engine cannot cancel it, while the
   * browser's own scrolling still happens. Bound on the overlay root, so it covers every
   * scroll region and the embedded attribute spender.
   */
  private stopWheelAtGate(root: HTMLElement): void {
    root.addEventListener('wheel', (event) => {
      event.stopPropagation();
    }, { passive: false });
  }

  /**
   * Persists the chosen class into the state paths the engine already reads.
   *
   * THE STATE PATHS CARRY THE PRESENTATION ID, not the class.
   *
   * `DriftBombLocalController`, `MultiplayerRuntimeCoordinator`, `GameModeManager`,
   * `PlayerStats` and `PlayerState` all read `lobby.localPlayer.archetype` or
   * `player.local.archetype` and call `getTropicalHorrorArchetype` on it. A frontier id
   * there would resolve to nothing and fall back to the default class - so the player's
   * chosen class would be replaced by another class exactly where it was supposed to take
   * effect.
   *
   * THE GATE IS THE ONLY WRITER OF THE ARCHETYPE APPEARANCE, and the last step here exists
   * because of that. `cloneTropicalHorrorArchetypeAppearance` FULL-REPLACES the appearance,
   * carrying its own `scaleX`/`scaleY`, so a silhouette written earlier - by the menu, when
   * the player picked a gender - was erased on the way into the world. The player's chosen
   * body silently reverted to the class's default every single launch.
   *
   * So the replace runs first and the silhouette is merged back on top, through the same
   * helper the menu used. Both sides read the same committed profile and run the same
   * merge, which is what makes it impossible for them to disagree.
   */
  private applySelection(classId: FrontierArchetypeId, options: { syncAllocator?: boolean } = {}): void {
    this.selected = classId;
    const presentationId = tropicalArchetypeForFrontier(classId);
    this.presentationId = presentationId;
    // A class with no presented counterpart still needs a VALID presentation id in the
    // state paths - the readers resolve an unknown id to the default class, so writing
    // the default is the same answer they would give, stated rather than guessed. The
    // notice below says the substitution happened.
    const effectivePresentationId = presentationId ?? DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID;
    const frontier = frontierFor(classId);
    const presentation = getTropicalHorrorArchetype(presentationId);
    const appearance = cloneTropicalHorrorArchetypeAppearance(effectivePresentationId);
    this.bodyColor = appearance.bodyColor;
    this.legColor = appearance.legColor;
    this.modelVariant = appearance.modelVariant;
    this.textureStyle = appearance.textureStyle;

    // Preserve the gender the player picked in the sheet. `cloneTropicalHorrorArchetypeAppearance`
    // returns a `TropicalHorrorArchetypeAppearance` that carries no `gender`, so writing it raw would
    // erase the choice the allocator just made.
    //
    // When `syncAllocator` is false we are adopting a committed character (from `adoptCommittedCharacter`).
    // The allocator is NOT synced yet — `setLocked(true)` runs later — so its gender is still the
    // default ('neutral'), not the committed character's gender ('undead', etc.). Reading it here
    // would write the default gender over the committed one, and the re-assertion below would keep
    // overriding it. Use the committed profile's gender instead when adopting.
    const committed = options.syncAllocator !== false ? null : this.committedProfile();
    const allocatorGender = committed?.gender ?? this.allocator.getProfile().gender;

    this.stateManager.set(STATE_ARCHETYPE_PATH, effectivePresentationId);
    this.stateManager.set(STATE_PLAYER_ARCHETYPE_PATH, effectivePresentationId);
    this.stateManager.set(STATE_PLAYERS_ARCHETYPE_PATH, effectivePresentationId);
    this.stateManager.set(STATE_APPEARANCE_PATH, { ...appearance, gender: allocatorGender });
    this.stateManager.set(STATE_PLAYER_APPEARANCE_PATH, { ...appearance, gender: allocatorGender });
    this.applyCommittedSilhouette();
    // Re-assert the allocator's gender: `applyCommittedSilhouette` can overwrite it
    // from a committed sheet, and the player's live choice in this screen wins.
    // MERGE, do not replace: `StateManager.set` swaps the whole value at the path, so
    // writing `{ gender }` here erased the appearance the class's presentation had just
    // authored - the exact "a later pass undid the builder" shape.
    const committedAppearance = this.stateManager.get(STATE_APPEARANCE_PATH);
    const committedBase = committedAppearance && typeof committedAppearance === 'object'
      ? (committedAppearance as Partial<AvatarAppearance>)
      : {};
    this.stateManager.set(STATE_APPEARANCE_PATH, { ...committedBase, gender: allocatorGender });
    const committedPlayerAppearance = this.stateManager.get(STATE_PLAYER_APPEARANCE_PATH);
    const committedPlayerBase = committedPlayerAppearance && typeof committedPlayerAppearance === 'object'
      ? (committedPlayerAppearance as Partial<AvatarAppearance>)
      : {};
    this.stateManager.set(STATE_PLAYER_APPEARANCE_PATH, { ...committedPlayerBase, gender: allocatorGender });
    persistTropicalHorrorArchetypeSelection(
      typeof window !== 'undefined' ? window.localStorage : null,
      effectivePresentationId,
    );
    try {
      window.localStorage?.setItem(STORAGE_KEY, classId);
    } catch {
      // Ignore storage failures in restrictive browser contexts.
    }

    // The class's OWN name, unless it has a presented one - a class with no
    // presentation must not be shown under another class's name.
    this.nameEl.textContent = presentationId === null
      ? frontier?.label ?? classId
      : presentation.displayName;
    this.titleEl.textContent = presentationId === null
      ? frontier?.label ?? classId
      : `“${presentation.title}” — ${presentation.subtitle}`;
    this.descEl.textContent = presentationId === null
      ? frontier?.blurb ?? ''
      : presentation.description;
    this.renderWeapons(classId);
    this.renderNotice(classId, presentationId);
    this.highlightListSelection();

    if (options.syncAllocator === true) {
      this.syncAllocatorClass(classId);
    }
  }

  /**
   * Writes the player's chosen body color to the appearance state paths, keeping the
   * rest of the appearance (from the class's presentation) intact.
   */
  private writeAppearance(): void {
    const current = this.stateManager.get(STATE_APPEARANCE_PATH);
    const base = current && typeof current === 'object' ? (current as Partial<AvatarAppearance>) : {};
    this.stateManager.set(STATE_APPEARANCE_PATH, {
      ...base,
      modelVariant: this.modelVariant,
      textureStyle: this.textureStyle,
      bodyColor: this.bodyColor,
      accentColor: this.accentColor,
      skinColor: this.skinColor,
      legColor: this.legColor,
      boneColor: this.boneColor,
    });
    const playerCurrent = this.stateManager.get(STATE_PLAYER_APPEARANCE_PATH);
    const playerBase = playerCurrent && typeof playerCurrent === 'object' ? (playerCurrent as Partial<AvatarAppearance>) : {};
    this.stateManager.set(STATE_PLAYER_APPEARANCE_PATH, {
      ...playerBase,
      modelVariant: this.modelVariant,
      textureStyle: this.textureStyle,
      bodyColor: this.bodyColor,
      accentColor: this.accentColor,
      skinColor: this.skinColor,
      legColor: this.legColor,
      boneColor: this.boneColor,
    });
  }

  /**
   * The starting kit, from the CLASS table.
   *
   * The kit the player actually receives is the class's `startItems` - that is what
   * `getSpawnLoadoutItems` grants and what the server validates. The tropical archetype's
   * `spawn.weapons` are the lobby's list, which a different mode reads. Showing the
   * lobby's list on the frontier's screen was a second answer to "what will I spawn
   * with".
   */
  private renderWeapons(classId: FrontierArchetypeId): void {
    this.weaponsEl.innerHTML = '';
    const items = frontierFor(classId)?.startItems ?? [];
    for (const item of items) {
      const chip = document.createElement('span');
      chip.textContent = item.label;
      chip.style.cssText = [
        'display:inline-block', 'padding:5px 10px', 'margin:0 6px 6px 0',
        'background:rgba(255,255,255,0.05)', 'border:1px solid #7a5c2e',
        'border-radius:3px', 'font-size:12px', 'color:#e0d4b6',
      ].join(';');
      this.weaponsEl.appendChild(chip);
    }
  }

  /**
   * The degraded-class notice.
   *
   * A class the game cannot present is not a different class, and the screen says so
   * rather than letting the substitution pass unnoticed.
   */
  private renderNotice(classId: FrontierArchetypeId, presentationId: TropicalHorrorArchetypeId | null): void {
    if (presentationId !== null) {
      this.noticeEl.textContent = '';
      this.noticeEl.style.display = 'none';
      return;
    }
    const frontier = frontierFor(classId);
    this.noticeEl.textContent =
      `${frontier?.label ?? classId} has no ritual presentation yet, so the default ` +
      'appearance is shown. The class, its sheet and its starting kit are unchanged.';
    this.noticeEl.style.display = 'block';
  }

  /**
   * Show the live avatar preview for the selected class. The identity panel owns its own
   * WebGL renderer, so its canvas is moved into this screen rather than creating a second
   * renderer for one preview.
   */
  private mountPreview(): void {
    if (!this.identity) {
      this.previewHost.style.cssText = [
        'width:100%', 'aspect-ratio:1/1', 'min-height:260px', 'max-height:46vh',
        'background:linear-gradient(180deg,#151109,#0a0806)',
        'border:1px solid #4a3a20', 'display:flex',
        'align-items:center', 'justify-content:center',
        'color:#6f6a5c', 'font-size:12px',
      ].join(';');
      this.previewHost.textContent = 'No preview available';
      return;
    }
    const canvas = this.identity.getViewportElement();
    // `max-height` + `object-fit` keep the square preview from forcing the left column
    // taller than the panel on short windows; the column scrolls instead.
    canvas.style.cssText = [
      'width:100%', 'aspect-ratio:1/1', 'max-height:46vh', 'display:block',
      'border:1px solid #4a3a20', 'background:#0b0b0b',
      'image-rendering:pixelated', 'min-height:260px', 'object-fit:contain',
    ].join(';');
    this.previewHost.style.cssText = 'display:block;';
    this.previewHost.appendChild(canvas);
  }

  private highlightListSelection(): void {
    for (const child of Array.from(this.listEl.children) as HTMLElement[]) {
      const active = child.dataset.archetypeId === this.selected;
      child.style.borderColor = active ? '#f2d06b' : '#4a3a20';
      child.style.background = active ? 'rgba(242,208,107,0.12)' : 'rgba(255,255,255,0.03)';
      child.style.color = active ? '#f2d06b' : '#b3a68c';
    }
  }

  /**
   * The class options.
   *
   * EACH OPTION CARRIES THE FRONTIER ID. That is the class - the thing the sheet stores,
   * the kit is looked up by, and the server validates. The option's NAME comes from the
   * presented class, through the shared bridge, with the class's own name underneath it
   * so the two families are legible rather than mysterious.
   *
   * THE LOCK RULE: the options are locked whenever a character exists. Only the option
   * matching that character is enabled, and the rest are disabled - so the enabled option
   * is a fact about the character rather than about whichever button was pressed last.
   */
  private buildClassList(): void {
    this.listEl.innerHTML = '';
    const locked = this.mode === 'character';
    for (const classId of FRONTIER_ARCHETYPE_IDS) {
      const presentationId = tropicalArchetypeForFrontier(classId);
      const presentation = getTropicalHorrorArchetype(presentationId);
      const frontier = frontierFor(classId);

      const entry = document.createElement('button');
      entry.type = 'button';
      entry.dataset.archetypeId = classId;
      entry.title = presentationId === null ? frontier?.blurb ?? '' : presentation.subtitle;
      const unavailable = locked && classId !== this.selected;
      entry.disabled = unavailable;
      entry.style.cssText = [
        'display:block', 'width:100%', 'text-align:left',
        'padding:10px 12px', 'margin-bottom:6px',
        'background:rgba(255,255,255,0.03)', 'border:1px solid #4a3a20',
        'border-radius:4px', 'color:#b3a68c',
        unavailable ? 'cursor:not-allowed;opacity:0.45' : 'cursor:pointer',
        'font-family:Georgia,serif', 'font-size:14px',
      ].join(';');

      const label = document.createElement('div');
      label.textContent = presentationId === null ? frontier?.label ?? classId : presentation.displayName;
      const className = document.createElement('div');
      className.textContent = frontier?.label ?? classId;
      className.style.cssText = 'font-size:11px;color:#9c8f74;letter-spacing:1px;';
      entry.appendChild(label);
      entry.appendChild(className);

      entry.addEventListener('click', () => {
        if (this.mode === 'character') return;
        this.applySelection(classId, { syncAllocator: true });
      });
      // NO HOVER-APPLY. It used to apply the hovered class, which meant a stray mouse
      // movement rewrote the class the state paths carried - and re-based the sheet's
      // fifteen spent points, because the class changed under the player's cursor. The
      // class changes when the player CLICKS it.
      this.listEl.appendChild(entry);
    }
  }

  /**
   * The character slot.
   *
   * NO CHARACTER: an empty tile the player clicks to create one. The class list is not
   * shown until they do - a list of classes to pick from blindly is exactly what the
   * player said they could not use.
   *
   * CREATING: the draft, so the slot is never empty while the sheet is open.
   *
   * CHARACTER: the character - its name and its class.
   */
  private renderSlot(): void {
    this.slotEl.innerHTML = '';
    const profile = this.committedProfile();

    if (this.mode === 'character' && profile !== null) {
      const selection = this.selectionFor(profile.archetypeId);
      const name = document.createElement('div');
      name.style.cssText = STYLE.slotName;
      name.textContent = profile.name;
      const classLine = document.createElement('div');
      classLine.style.cssText = STYLE.slotSub;
      classLine.textContent = selection?.displayName ?? profile.archetypeId;
      const state = document.createElement('div');
      state.style.cssText = STYLE.slotSub;
      state.textContent = isFrontierCharacterLocked() ? 'PLAYED - LOCKED' : 'COMMITTED';
      this.slotEl.appendChild(name);
      this.slotEl.appendChild(classLine);
      this.slotEl.appendChild(state);
      this.slotEl.style.cssText = STYLE.slot;
      return;
    }

    if (this.mode === 'creating') {
      const selection = this.selectionFor(this.selected);
      const name = document.createElement('div');
      name.style.cssText = STYLE.slotName;
      name.textContent = selection?.displayName ?? this.selected;
      const state = document.createElement('div');
      state.style.cssText = STYLE.slotSub;
      state.textContent = 'NOT YET CREATED';
      this.slotEl.appendChild(name);
      this.slotEl.appendChild(state);
      this.slotEl.style.cssText = STYLE.slot;
      return;
    }

    const plus = document.createElement('div');
    plus.style.cssText = 'font-size:26px;line-height:1;color:#f2d06b;';
    plus.textContent = '+';
    const label = document.createElement('div');
    label.style.cssText = STYLE.slotName;
    label.textContent = 'CREATE CHARACTER';
    const hint = document.createElement('div');
    hint.style.cssText = STYLE.slotSub;
    hint.textContent = 'NO CHARACTER YET';
    this.slotEl.appendChild(plus);
    this.slotEl.appendChild(label);
    this.slotEl.appendChild(hint);
    this.slotEl.style.cssText = `${STYLE.slot};${STYLE.slotEmpty}`;
  }

  /**
   * Open the creation view: the class list and the sheet.
   *
   * The empty slot is the entry point, and so is the button that says the same thing -
   * two affordances for one action, both visible, so a player who looked at the button is
   * never stuck looking at an empty screen.
   */
  private openCreation(): void {
    if (this.mode === 'character') return;
    this.mode = 'creating';
    this.render();
  }

  /**
   * Commit the sheet and show the character.
   *
   * The sheet is written ONCE, here, and nowhere else: a character that exists is a fact,
   * and a form that could rewrite it is a second form for one character.
   */
  private createCharacter(): void {
    const profile = this.allocator.commit();
    this.selected = profile.archetypeId;
    this.mode = 'character';
    this.allocator.setLocked(true);
    this.render();
    this.applySelection(this.selected, { syncAllocator: false });
  }

  /**
   * The sheet changed. If it changed CLASS, the screen follows.
   *
   * The allocator owns the sheet, and the sheet owns the class - so the class list mirrors
   * it, and the list drives it. Before this, the sheet's ARCHETYPE row and this screen's
   * list were two pickers for one value, and the class the server validated was whichever
   * one the player touched last.
   */
  private onAllocatorProfileChanged(profile: ICharacterProfile): void {
    if (!this.allocatorWired) return;
    if (profile.archetypeId === this.selected) return;
    if (this.mode === 'character') {
      // A committed character is immutable here. Put the sheet back rather than let it
      // drift away from the character the player is looking at.
      const committed = loadFrontierCharacterProfile();
      if (committed !== null && committed.archetypeId !== profile.archetypeId) {
        this.allocator.setProfile(committed);
      }
      return;
    }
    this.applySelection(profile.archetypeId, { syncAllocator: false });
  }

  /**
   * Drive the sheet's class from this screen's list.
   *
   * The sheet re-bases its points on a class change, exactly as its own class row does -
   * so the fifteen free points are not carried from one class into another.
   *
   * The NAME follows the class only while it is still the class's own label - that is,
   * only while nobody has typed one. A name the player chose is kept.
   */
  private syncAllocatorClass(classId: FrontierArchetypeId): void {
    if (this.mode === 'character') return;
    const profile = this.allocator.getProfile();
    if (profile.archetypeId === classId) return;
    const frontier = frontierFor(classId);
    if (frontier === null) return;
    const previous = frontierFor(profile.archetypeId);
    const name = previous !== null && profile.name === previous.label
      ? frontier.label
      : profile.name;
    this.allocator.setProfile({
      ...profile,
      name,
      archetypeId: classId,
      allocation: { ...frontier.baseAllocation },
    });
  }

  /**
   * The button's label, and what it does.
   *
   * - `empty`     - "CHOOSE A CLASS": opens the creation view.
   * - `creating`  - "CREATE CHARACTER": commits the sheet.
   * - `character` - "JOIN WORLD" in the hub, "ENTER THE FRONTIER" otherwise.
   */
  private enterLabel(): string {
    if (this.mode === 'empty') return 'CHOOSE A CLASS';
    if (this.mode === 'creating') return 'CREATE CHARACTER';
    return this.flow === 'hub' ? 'JOIN WORLD' : 'ENTER THE FRONTIER';
  }

  private onEnter(): void {
    if (this.mode === 'empty') {
      this.openCreation();
      return;
    }
    if (this.mode === 'creating') {
      this.createCharacter();
      return;
    }
    this.confirm();
  }

  private render(): void {
    this.root?.remove();
    const root = document.createElement('div');
    root.id = 'aurelia-character-select';
    root.style.cssText = STYLE.overlay;

    const panel = document.createElement('div');
    panel.style.cssText = STYLE.panel;

    const left = document.createElement('div');
    left.style.cssText = STYLE.left;
    const heading = document.createElement('div');
    heading.textContent =
      this.mode === 'character' ? 'YOUR CHARACTER'
      : this.mode === 'creating' ? 'CHOOSE YOUR PATH'
      : 'A CHARACTER AWAITS';
    heading.style.cssText = STYLE.title;
    const sub = document.createElement('div');
    sub.textContent = 'AURELIA FRONTIER';
    sub.style.cssText = STYLE.subtitle;
    left.appendChild(heading);
    left.appendChild(sub);
    this.renderSlot();
    left.appendChild(this.slotEl);
    left.appendChild(this.previewHost);
    panel.appendChild(left);

    const right = document.createElement('div');
    right.style.cssText = STYLE.right;
    // Scrollable content region. Everything that can grow is appended to this node
    // instead of directly to `right`.
    const rightScroll = document.createElement('div');
    rightScroll.style.cssText = STYLE.rightScroll;

    if (this.mode === 'empty') {
      const note = document.createElement('div');
      note.style.cssText = STYLE.emptyNote;
      note.textContent =
        'You have no character in the Frontier yet. Create one to choose a class, ' +
        'spend your attribute points and enter the world.';
      rightScroll.appendChild(note);
    } else {
      this.nameEl.style.cssText = STYLE.className;
      this.titleEl.style.cssText = STYLE.classTitle;
      this.descEl.style.cssText = STYLE.classDesc;
      rightScroll.appendChild(this.nameEl);
      rightScroll.appendChild(this.titleEl);
      rightScroll.appendChild(this.descEl);

      // Model variant selector - the player's chosen body model, synced to the
      // appearance paths (matches the customize screen's Model control).
      const modelHeading = document.createElement('div');
      modelHeading.textContent = 'MODEL';
      modelHeading.style.cssText = `${STYLE.subtitle};margin-top:12px;`;
      rightScroll.appendChild(modelHeading);

      const modelWrap = document.createElement('div');
      modelWrap.style.cssText = 'display:flex;gap:8px;align-items:center;';
      const modelLabel = document.createElement('span');
      modelLabel.textContent = 'Model';
      modelLabel.style.cssText = 'font-size:12px;color:#9c8f74;min-width:44px;';
      const modelSelect = document.createElement('select');
      modelSelect.style.cssText = 'width:100%;padding:6px 8px;background:rgba(0,0,0,0.35);border:1px solid #4a3a20;color:#e8dcc2;font-family:Georgia,serif;font-size:12px;';
      for (const variant of AVATAR_MODEL_VARIANTS) {
        const option = document.createElement('option');
        option.value = variant;
        option.textContent = variant;
        modelSelect.appendChild(option);
      }
      modelSelect.value = this.modelVariant;
      modelSelect.addEventListener('change', () => {
        this.modelVariant = modelSelect.value as AvatarModelVariant;
        this.writeAppearance();
      });
      modelWrap.appendChild(modelLabel);
      modelWrap.appendChild(modelSelect);
      rightScroll.appendChild(modelWrap);

      // Texture style selector - the player's chosen surface pattern.
      const textureHeading = document.createElement('div');
      textureHeading.textContent = 'TEXTURE';
      textureHeading.style.cssText = `${STYLE.subtitle};margin-top:12px;`;
      rightScroll.appendChild(textureHeading);

      const textureWrap = document.createElement('div');
      textureWrap.style.cssText = 'display:flex;gap:8px;align-items:center;';
      const textureLabel = document.createElement('span');
      textureLabel.textContent = 'Texture';
      textureLabel.style.cssText = 'font-size:12px;color:#9c8f74;min-width:44px;';
      const textureSelect = document.createElement('select');
      textureSelect.style.cssText = 'width:100%;padding:6px 8px;background:rgba(0,0,0,0.35);border:1px solid #4a3a20;color:#e8dcc2;font-family:Georgia,serif;font-size:12px;';
      for (const style of AVATAR_TEXTURE_STYLES) {
        const option = document.createElement('option');
        option.value = style;
        option.textContent = style;
        textureSelect.appendChild(option);
      }
      textureSelect.value = this.textureStyle;
      textureSelect.addEventListener('change', () => {
        this.textureStyle = textureSelect.value as AvatarTextureStyle;
        this.writeAppearance();
      });
      textureWrap.appendChild(textureLabel);
      textureWrap.appendChild(textureSelect);
      rightScroll.appendChild(textureWrap);

      // Body color picker - the player's chosen tint, synced to the appearance paths.
      const colorHeading = document.createElement('div');
      colorHeading.textContent = 'BODY COLOR';
      colorHeading.style.cssText = `${STYLE.subtitle};margin-top:12px;`;
      rightScroll.appendChild(colorHeading);

      const colorWrap = document.createElement('div');
      colorWrap.style.cssText = 'display:flex;gap:8px;align-items:center;';
      const colorLabel = document.createElement('span');
      colorLabel.textContent = 'Body';
      colorLabel.style.cssText = 'font-size:12px;color:#9c8f74;min-width:44px;';
      const colorInput = document.createElement('input');
      colorInput.type = 'color';
      colorInput.value = `#${this.bodyColor.toString(16).padStart(6, '0')}`;
      colorInput.style.cssText = 'width:44px;height:32px;padding:0;border:none;background:none;cursor:pointer;';
      colorInput.addEventListener('input', () => {
        this.bodyColor = Number.parseInt(String(colorInput.value).replace('#', ''), 16);
        this.writeAppearance();
      });
      colorWrap.appendChild(colorLabel);
      colorWrap.appendChild(colorInput);
      rightScroll.appendChild(colorWrap);

      // Wardrobe color pickers — accent, skin and leg, so the player can dress
      // the avatar rather than being stuck with the class default.
       const wardrobeColors: Array<{ label: string; key: 'accentColor' | 'skinColor' | 'legColor' | 'boneColor'; value: number }> = [
         { label: 'Accent', key: 'accentColor', value: this.accentColor },
         { label: 'Skin', key: 'skinColor', value: this.skinColor },
         { label: 'Legs', key: 'legColor', value: this.legColor },
         { label: 'Bones', key: 'boneColor', value: this.boneColor },
       ];
      for (const { label, key, value } of wardrobeColors) {
        const wrap = document.createElement('div');
        wrap.style.cssText = 'display:flex;gap:8px;align-items:center;';
        const lbl = document.createElement('span');
        lbl.textContent = label;
        lbl.style.cssText = 'font-size:12px;color:#9c8f74;min-width:44px;';
        const input = document.createElement('input');
        input.type = 'color';
        input.value = `#${value.toString(16).padStart(6, '0')}`;
        input.style.cssText = 'width:44px;height:32px;padding:0;border:none;background:none;cursor:pointer;';
        input.addEventListener('input', () => {
          this[key] = Number.parseInt(String(input.value).replace('#', ''), 16);
          this.writeAppearance();
        });
        wrap.appendChild(lbl);
        wrap.appendChild(input);
        rightScroll.appendChild(wrap);
      }

      this.noticeEl.style.cssText = STYLE.notice;
      rightScroll.appendChild(this.noticeEl);

      const weaponHeading = document.createElement('div');
      weaponHeading.textContent = 'STARTING KIT';
      weaponHeading.style.cssText = `${STYLE.subtitle};margin-top:10px;`;
      rightScroll.appendChild(weaponHeading);
      rightScroll.appendChild(this.weaponsEl);

      const classHeading = document.createElement('div');
      classHeading.textContent = 'CLASS';
      classHeading.style.cssText = `${STYLE.subtitle};margin-top:10px;`;
      rightScroll.appendChild(classHeading);
      this.buildClassList();
      rightScroll.appendChild(this.listEl);

      // The D2 attribute spender. Appended after the class list so the existing class
      // picker and preview stay exactly where they were - this is an addition to the
      // panel, not a rearrangement of it.
      const allocatorHeading = document.createElement('div');
      allocatorHeading.textContent = 'CHARACTER SHEET';
      allocatorHeading.style.cssText = `${STYLE.subtitle};margin-top:12px;`;
      rightScroll.appendChild(allocatorHeading);
      const allocatorElement = this.allocator.getElement();
      if (allocatorElement) rightScroll.appendChild(allocatorElement);
    }
    right.appendChild(rightScroll);

    const actions = document.createElement('div');
    actions.style.cssText = STYLE.actions;
    const enter = document.createElement('button');
    enter.type = 'button';
    enter.textContent = this.enterLabel();
    enter.style.cssText = `${STYLE.button};flex:1;background:#6b4f26;`;
    enter.addEventListener('click', () => this.onEnter());
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Back';
    cancel.style.cssText = STYLE.button;
    cancel.addEventListener('click', () => this.finish(null));
    actions.appendChild(enter);
    actions.appendChild(cancel);
    right.appendChild(actions);

    panel.appendChild(right);
    root.appendChild(panel);
    document.body.appendChild(root);
    this.root = root;
    // Bound after the subtree is attached so it covers the scroll regions and the
    // embedded attribute spender. The listener dies with the node when `finish()`
    // removes the root.
    this.stopWheelAtGate(root);

    this.mountPreview();
  }

  private confirm(): void {
    // The class the sheet holds is the class the player gets. Writing the state paths
    // from it - rather than from whatever was last hovered or clicked on this screen - is
    // what keeps the two class systems from disagreeing about the same character.
    this.applySelection(this.allocator.getProfile().archetypeId, { syncAllocator: false });
    const selection = this.selectionFor(this.selected);
    if (selection === null) {
      this.finish(null);
      return;
    }
    this.finish(selection);
  }

  private finish(selection: AureliaCharacterSelection | null): void {
    // The preview canvas is returned to the identity panel so the next menu render still
    // has a live preview attached.
    this.allocator.dispose();
    this.root?.remove();
    this.root = null;
    this.previewHost.innerHTML = '';
    this.resolved = true;
    const resolve = this.resolve;
    this.resolve = null;
    resolve?.(selection);
  }
}

export interface AureliaCharacterSelectStatePaths {
  archetype: typeof STATE_ARCHETYPE_PATH;
  appearance: typeof STATE_APPEARANCE_PATH;
}
