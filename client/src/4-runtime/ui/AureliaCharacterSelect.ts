import {
  cloneTropicalHorrorArchetypeAppearance,
  getTropicalHorrorArchetype,
  listTropicalHorrorArchetypes,
  persistTropicalHorrorArchetypeSelection,
  type TropicalHorrorArchetypeId,
} from '../../2-systems/ArchetypeDefinitions';
import type { MenuIdentitySystem } from './MenuIdentitySystem';
import { AureliaAttributeAllocator, isFrontierCharacterLocked, loadFrontierCharacterProfile } from './AureliaAttributeAllocator';
import { applyCharacterSilhouette, CHARACTER_APPEARANCE_PATHS, type ICharacterProfile } from '../../2-systems/gameplay/systems/frontier/FrontierContracts';

/**
 * Diablo-style character gate for Aurelia Frontier.
 *
 * Shown after the player picks Aurelia Frontier in the main menu and before the
 * world is generated. The player picks a class from the existing archetype
 * definitions, sees the same live 3D avatar preview used by the identity panel,
 * and confirms — only then does the world build begin.
 *
 * The selection is persisted into the same state paths the rest of the engine
 * already reads, so the chosen class flows into the spawn loadout, the avatar
 * appearance, and the player HUD theme without any extra plumbing.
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
 * world — the menu merged into one pair, the gate replaced a different pair, and neither
 * noticed. One definition, referenced twice.
 */
const [STATE_APPEARANCE_PATH, STATE_PLAYER_APPEARANCE_PATH] = CHARACTER_APPEARANCE_PATHS;

const STORAGE_KEY = 'aurelia.selected-character';

export interface CharacterSelectStateStore {
  get(path: string): unknown;
  set(path: string, value: unknown): boolean | void;
}

export interface AureliaCharacterSelection {
  archetypeId: TropicalHorrorArchetypeId;
  displayName: string;
  classLabel: string;
}

const STYLE = {
  // z-index must stay ABOVE the loading overlay (12000). The gate is opened
  // while the overlay is still mounted, and a lower value left the overlay
  // swallowing every click: the sheet was visible but no button responded.
  overlay: [
    'position:fixed', 'inset:0', 'z-index:13000',
    'display:none', 'align-items:center', 'justify-content:center',
    'background:radial-gradient(circle at 50% 35%,#1b1610 0%,#070605 72%)',
    'font-family:Georgia,serif', 'color:#e8dcc2',
    // `cursor` is inherited, and `PlayController` writes an inline
    // `cursor: none` on <body> while the pointer is locked. Declaring it here
    // means the sheet never depends on that having been cleaned up — the gate is
    // a modal DOM screen, so it always shows a pointer.
    'cursor:default',
  ].join(';'),
  panel: [
    'display:flex', 'gap:20px', 'padding:24px 28px',
    'background:linear-gradient(180deg,rgba(20,16,11,0.97),rgba(10,8,6,0.97))',
    'border:1px solid #7a5c2e', 'border-radius:8px',
    'box-shadow:0 30px 90px rgba(0,0,0,0.8)',
    'max-width:min(1020px,94vw)', 'max-height:92vh',
    // The right column carries the D2 character sheet, so the panel is always
    // taller than the viewport. Without `overflow:hidden` the columns grew to
    // their content height, `margin-top:auto` had no free space to consume, and
    // the ENTER/BACK buttons were pushed hundreds of pixels below the fold —
    // unreachable by mouse. Bounding the panel here is what makes the internal
    // scroll regions (and therefore the pinned action bar) work.
    'overflow:hidden',
  ].join(';'),
  left: [
    'display:flex', 'flex-direction:column', 'gap:10px',
    'min-width:300px', 'width:44%', 'min-height:0', 'overflow-y:auto',
  ].join(';'),
  right: 'display:flex;flex-direction:column;gap:0;flex:1;min-width:0;min-height:0;',
  /**
   * The scrolling half of the right column. Everything that can grow lives in
   * here — description, attributes, weapon chips, the class list, and the D2
   * character sheet — so the sheet can be as long as it likes without pushing
   * the confirm button off screen.
   */
  rightScroll: 'display:flex;flex-direction:column;gap:12px;flex:1;min-height:0;overflow-y:auto;padding-right:6px;',
  title: 'font-size:24px;letter-spacing:6px;color:#f2d06b;',
  subtitle: 'font-size:12px;color:#9c8f74;letter-spacing:2px;',
  className: 'font-size:30px;color:#f2d06b;letter-spacing:1px;',
  classTitle: 'font-size:15px;color:#c9b98f;font-style:italic;',
  classDesc: 'font-size:13px;color:#b3a68c;line-height:1.6;',
  statRow: 'display:flex;align-items:center;gap:10px;font-size:12px;color:#a89b80;',
  statBar: 'flex:1;height:6px;background:rgba(255,255,255,0.08);border-radius:3px;overflow:hidden;',
  statFill: 'height:100%;background:linear-gradient(90deg,#8a6a32,#f2d06b);',
  /**
   * Always-visible footer. `flex-shrink:0` keeps it out of the scroll region, so
   * the buttons stay reachable no matter how long the character sheet gets. The
   * `margin-top:auto` that used to live here is what silently relocated them.
   */
  actions: 'display:flex;gap:10px;padding-top:14px;flex-shrink:0;',
  button: [
    'padding:11px 18px', 'background:#5c4322', 'color:#f4e8cc',
    'border:1px solid #8a6a32', 'border-radius:4px', 'cursor:pointer',
    'font-family:Georgia,serif', 'font-size:14px', 'letter-spacing:1px',
  ].join(';'),
} as const;

function weaponLabel(weaponId: string): string {
  return weaponId
    .replace(/^weapon_/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export class AureliaCharacterSelect {
  private root: HTMLDivElement | null = null;
  private readonly previewHost: HTMLDivElement;
  private readonly nameEl: HTMLDivElement;
  private readonly titleEl: HTMLDivElement;
  private readonly descEl: HTMLDivElement;
  private readonly statsEl: HTMLDivElement;
  private readonly weaponsEl: HTMLDivElement;
  private readonly listEl: HTMLDivElement;
  private selected: TropicalHorrorArchetypeId;
  private confirmationOnly = false;
  private resolved = false;
  private resolve: ((selection: AureliaCharacterSelection | null) => void) | null = null;
  /**
   * The D2 attribute spender, embedded in this screen rather than shipped as a
   * second competing gate. Created eagerly so the D2 sheet is visible
   * immediately; it is disposed in `finish()` alongside the preview.
   */
  private readonly allocator: AureliaAttributeAllocator;

  constructor(
    private readonly stateManager: CharacterSelectStateStore,
    private readonly identity: MenuIdentitySystem | null,
  ) {
    this.selected = this.readPersistedSelection();
    this.previewHost = document.createElement('div');
    this.nameEl = document.createElement('div');
    this.titleEl = document.createElement('div');
    this.descEl = document.createElement('div');
    this.statsEl = document.createElement('div');
    this.weaponsEl = document.createElement('div');
    this.listEl = document.createElement('div');
    // The session id is diagnostics only; the sheet's real identity is the
    // stored payload. Seeded from the stored profile so a returning player
    // sees their own allocation rather than a blank sheet.
    this.allocator = new AureliaAttributeAllocator('aurelia_character_select');

    // A character that has already been played opens READ-ONLY, with a stated reason.
    //
    // Read from the cache the auth layer and the join path maintain, not fetched here: this is
    // a synchronous DOM constructor, and a control whose enabled state depends on a request that
    // has not answered yet is a control that flickers. The allocator refuses the WRITE as well,
    // so this is the courtesy and that is the rule — a screen that forgot to disable would be
    // annoying, whereas a screen that disabled but still wrote would reintroduce the silent
    // revert this whole path exists to remove.
    this.allocator.setLocked(isFrontierCharacterLocked());
  }

  /**
   * Restores the last chosen class so returning players land on the same
   * character they picked before, matching how a persistent MMO gate behaves.
   */
  private readPersistedSelection(): TropicalHorrorArchetypeId {
    const archetypes = listTropicalHorrorArchetypes().map((entry) => entry.id);
    const fromState = this.stateManager.get(STATE_PLAYER_ARCHETYPE_PATH);
    if (typeof fromState === 'string' && archetypes.includes(fromState as TropicalHorrorArchetypeId)) {
      return fromState as TropicalHorrorArchetypeId;
    }
    try {
      const stored = window.localStorage?.getItem(STORAGE_KEY);
      if (typeof stored === 'string' && archetypes.includes(stored as TropicalHorrorArchetypeId)) {
        return stored as TropicalHorrorArchetypeId;
      }
    } catch {
      // Ignore storage failures in restrictive browser contexts.
    }
    return archetypes[0];
  }

  /**
   * Opens the screen and resolves once the player confirms (with their choice)
   * or cancels (null). Only the first call is honoured, so a double open cannot
   * leave a second dangling promise.
   *
   * ONE SHEET PER LAUNCH. A player who already has a committed character does not get
   * asked again: the menu's `character` screen is where a character is made or changed,
   * and a hosted frontier reads that sheet — the server was sent it at `HOST_GAME` time,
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
    this.confirmationOnly = adopted !== null;

    this.render();
    this.root!.style.display = 'flex';
    this.reclaimPointerForGate();
    this.applySelection(this.selected);
    return new Promise<AureliaCharacterSelection | null>((resolve) => {
      this.resolve = resolve;
    });
  }

  /**
   * Apply an already-committed character, or null when there is none to adopt.
   *
   * Returns null for a sheet whose archetype is not one this gate can honour, which is a
   * real case rather than a theoretical one: the profile contract and the TropicalHorror
   * archetype table are separate surfaces, and a character from one is not necessarily
   * valid in the other. Falling through to the form is the correct outcome there — the
   * player picks something the gate understands instead of being rejected.
   */
  private adoptCommittedCharacter(): AureliaCharacterSelection | null {
    const profile = loadFrontierCharacterProfile();
    if (profile === null) return null;

    const archetype = getTropicalHorrorArchetype(profile.archetypeId as TropicalHorrorArchetypeId);
    if (archetype === null || archetype === undefined) return null;

    this.selected = archetype.id;
    this.applySelection(archetype.id);
    return {
      archetypeId: archetype.id,
      displayName: archetype.displayName,
      classLabel: archetype.stats.classLabel,
    };
  }

  /**
   * Merge the committed character's silhouette onto the appearance paths.
   *
   * Called after every archetype write, so the class's own full-replace cannot undo it.
   * A missing or unreadable sheet is not an error: it just means the player has never
   * committed one, and the archetype's default body is correct.
   */
  private applyCommittedSilhouette(): void {
    const profile = this.committedProfile();
    if (profile === null) return;
    applyCharacterSilhouette(this.stateManager, profile);
  }

  /** The committed sheet, or null. Read once per apply rather than cached — see below. */
  private committedProfile(): ICharacterProfile | null {
    // Not memoised. It is read on every archetype click, and it can legitimately change
    // inside one of these screens — `confirm()` writes the allocator's sheet, which may
    // carry a different gender than the one that was there when the gate opened. A cached
    // copy would apply a silhouette the player has already replaced.
    return loadFrontierCharacterProfile();
  }

  /**
   * Takes the mouse back from gameplay so the gate is actually clickable.
   *
   * TWO independent things were hiding the cursor, and both had to go:
   *
   * 1. **Pointer lock was still engaged.** The main menu primes the lock inside
   *    the launch click (`UICompositionCoordinator.primeGameplayPointerCapture`
   *    -> `PlayController.beginPlaySessionPointerCapture`, which requests the
   *    lock without requiring the controller to be enabled). Nothing released it
   *    before this gate opened, and a locked pointer renders no cursor at all
   *    and routes every mouse event to the canvas regardless of CSS — so the
   *    buttons were visible, correctly positioned, and unclickable.
   *
   * 2. **`PlayController` sets `cursor: none` inline on `<body>`** while locked
   *    (`setGameplayCursorHidden`). `cursor` is an inherited property and this
   *    overlay is appended to `<body>`, so even after unlocking, every part of
   *    the sheet that does not declare its own cursor stayed invisible. The
   *    buttons re-declare it, which is why the cursor flickered back over them.
   *
   * The input context is still `editor` at this point (`forceMode('play')` runs
   * later, in `activateLocalGameplayInput`), which is also why `stopWheelAtGate`
   * is needed for scrolling.
   */
  private reclaimPointerForGate(): void {
    if (document.pointerLockElement) {
      document.exitPointerLock();
    }
    // `''` restores the stylesheet/inherited value; PlayController's own
    // `pointerlockchange` handler has nothing left to undo because we are no
    // longer locked.
    if (document.body) {
      document.body.style.cursor = '';
    }
  }

  /**
   * Stops the gate's wheel events before they reach the engine's global wheel
   * handler.
   *
   * `InputManager` binds a non-passive `wheel` listener on `window`
   * (`InputManager.ts:86`) and routes it by input context. While the gate is
   * open the context is still `editor`, so a scroll over this overlay lands in
   * `EditorController.handleWheel`, which calls `e.preventDefault()`
   * unconditionally (`EditorController.ts:409-411`) for editor-camera dolly. That
   * cancels the browser's default scroll for the whole event, so the sheet's
   * `overflow-y:auto` columns never scrolled — the only reason it appeared to
   * work sometimes was hovering a `<button>`, which routes to the UI manager
   * instead.
   *
   * `stopPropagation` (without `preventDefault`) is exactly the right lever: the
   * event never reaches the `window` listener, so the engine cannot cancel it,
   * while the browser's own scrolling still happens. Bound on the overlay root,
   * so it covers every scroll region and the embedded attribute spender.
   */
  private stopWheelAtGate(root: HTMLElement): void {
    root.addEventListener('wheel', (event) => {
      event.stopPropagation();
    }, { passive: false });
  }

  /**
   * Persists the chosen class into the state paths the engine already reads.
   *
   * THE GATE IS THE ONLY WRITER OF THE ARCHETYPE APPEARANCE, and the last step here
   * exists because of that. `cloneTropicalHorrorArchetypeAppearance` FULL-REPLACES the
   * appearance, carrying its own `scaleX`/`scaleY`, so a silhouette written earlier — by
   * the menu, when the player picked a gender — was erased on the way into the world. The
   * player's chosen body silently reverted to the class's default every single launch.
   *
   * So the replace runs first and the silhouette is merged back on top, through the same
   * helper the menu used. Both sides read the same committed profile and run the same
   * merge, which is what makes it impossible for them to disagree.
   */
  private applySelection(archetypeId: TropicalHorrorArchetypeId): void {
    this.selected = archetypeId;
    const archetype = getTropicalHorrorArchetype(archetypeId);
    const appearance = cloneTropicalHorrorArchetypeAppearance(archetypeId);

    this.stateManager.set(STATE_ARCHETYPE_PATH, archetypeId);
    this.stateManager.set(STATE_PLAYER_ARCHETYPE_PATH, archetypeId);
    this.stateManager.set(STATE_PLAYERS_ARCHETYPE_PATH, archetypeId);
    this.stateManager.set(STATE_APPEARANCE_PATH, { ...appearance });
    this.stateManager.set(STATE_PLAYER_APPEARANCE_PATH, { ...appearance });
    this.applyCommittedSilhouette();
    persistTropicalHorrorArchetypeSelection(
      typeof window !== 'undefined' ? window.localStorage : null,
      archetypeId,
    );
    try {
      window.localStorage?.setItem(STORAGE_KEY, archetypeId);
    } catch {
      // Ignore storage failures in restrictive browser contexts.
    }

    this.nameEl.textContent = archetype.displayName;
    this.titleEl.textContent = `“${archetype.title}” — ${archetype.subtitle}`;
    this.descEl.textContent = archetype.description;
    this.renderStats(archetype.stats.maxHealth, archetype.stats.maxShield, archetype.stats.moveSpeed);
    this.weaponsEl.innerHTML = '';
    for (const weaponId of archetype.spawn.weapons) {
      const chip = document.createElement('span');
      chip.textContent = weaponLabel(weaponId);
      chip.style.cssText = [
        'display:inline-block', 'padding:5px 10px', 'margin:0 6px 6px 0',
        'background:rgba(255,255,255,0.05)', 'border:1px solid #7a5c2e',
        'border-radius:3px', 'font-size:12px', 'color:#e0d4b6',
      ].join(';');
      this.weaponsEl.appendChild(chip);
    }
    this.highlightListSelection();
  }

  /**
   * Shows the live avatar preview for the selected class. The identity panel
   * owns its own WebGL renderer, so its canvas is moved into this screen rather
   * than creating a second renderer for one preview.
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
    // `max-height` + `object-fit` keep the square preview from forcing the left
    // column taller than the panel on short windows; the column scrolls instead.
    canvas.style.cssText = [
      'width:100%', 'aspect-ratio:1/1', 'max-height:46vh', 'display:block',
      'border:1px solid #4a3a20', 'background:#0b0b0b',
      'image-rendering:pixelated', 'min-height:260px', 'object-fit:contain',
    ].join(';');
    this.previewHost.style.cssText = 'display:block;';
    this.previewHost.appendChild(canvas);
  }

  private renderStats(maxHealth: number, maxShield: number, moveSpeed: number): void {
    const rows: Array<[string, number, number]> = [
      ['Vitality', maxHealth, 200],
      ['Shield', maxShield, 60],
      ['Speed', moveSpeed, 8],
    ];
    this.statsEl.innerHTML = '';
    for (const [label, value, max] of rows) {
      const row = document.createElement('div');
      row.style.cssText = STYLE.statRow;
      const name = document.createElement('span');
      name.textContent = label;
      name.style.cssText = 'width:70px;';
      const track = document.createElement('div');
      track.style.cssText = STYLE.statBar;
      const fill = document.createElement('div');
      fill.style.cssText = `${STYLE.statFill}width:${Math.round((value / max) * 100)}%;`;
      track.appendChild(fill);
      const text = document.createElement('span');
      text.textContent = String(Math.round(value * 10) / 10);
      text.style.cssText = 'width:40px;text-align:right;color:#e8dcc2;';
      row.appendChild(name);
      row.appendChild(track);
      row.appendChild(text);
      this.statsEl.appendChild(row);
    }
  }

  private highlightListSelection(): void {
    for (const child of Array.from(this.listEl.children) as HTMLElement[]) {
      const active = child.dataset.archetypeId === this.selected;
      child.style.borderColor = active ? '#f2d06b' : '#4a3a20';
      child.style.background = active ? 'rgba(242,208,107,0.12)' : 'rgba(255,255,255,0.03)';
      child.style.color = active ? '#f2d06b' : '#b3a68c';
    }
  }

  private buildClassList(): void {
    this.listEl.innerHTML = '';
    for (const archetype of listTropicalHorrorArchetypes()) {
      const entry = document.createElement('button');
      entry.type = 'button';
      entry.dataset.archetypeId = archetype.id;
      entry.textContent = archetype.displayName;
      const unavailable = this.confirmationOnly && archetype.id !== this.selected;
      entry.disabled = unavailable;
      entry.style.cssText = [
        'display:block', 'width:100%', 'text-align:left',
        'padding:10px 12px', 'margin-bottom:6px',
        'background:rgba(255,255,255,0.03)', 'border:1px solid #4a3a20',
        'border-radius:4px', 'color:#b3a68c', unavailable ? 'cursor:not-allowed' : 'cursor:pointer',
        unavailable ? 'opacity:0.45' : '',
        'font-family:Georgia,serif', 'font-size:14px',
      ].join(';');
      entry.addEventListener('click', () => {
        if (!this.confirmationOnly) this.applySelection(archetype.id);
      });
      entry.addEventListener('mouseenter', () => {
        if (!this.confirmationOnly) this.applySelection(archetype.id);
      });
      this.listEl.appendChild(entry);
    }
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
    heading.textContent = this.confirmationOnly ? 'YOUR CHARACTER' : 'CHOOSE YOUR PATH';
    heading.style.cssText = STYLE.title;
    const sub = document.createElement('div');
    sub.textContent = 'AURELIA FRONTIER';
    sub.style.cssText = STYLE.subtitle;
    left.appendChild(heading);
    left.appendChild(sub);
    left.appendChild(this.previewHost);
    panel.appendChild(left);

    const right = document.createElement('div');
    right.style.cssText = STYLE.right;
    // Scrollable content region. Everything that can grow is appended to this
    // node instead of directly to `right`.
    const rightScroll = document.createElement('div');
    rightScroll.style.cssText = STYLE.rightScroll;
    this.nameEl.style.cssText = STYLE.className;
    this.titleEl.style.cssText = STYLE.classTitle;
    this.descEl.style.cssText = STYLE.classDesc;
    rightScroll.appendChild(this.nameEl);
    rightScroll.appendChild(this.titleEl);
    rightScroll.appendChild(this.descEl);

    const statHeading = document.createElement('div');
    statHeading.textContent = 'ATTRIBUTES';
    statHeading.style.cssText = `${STYLE.subtitle};margin-top:6px;`;
    rightScroll.appendChild(statHeading);
    this.statsEl.style.cssText = 'display:flex;flex-direction:column;gap:6px;';
    rightScroll.appendChild(this.statsEl);

    const weaponHeading = document.createElement('div');
    weaponHeading.textContent = 'STARTING ARMS';
    weaponHeading.style.cssText = `${STYLE.subtitle};margin-top:10px;`;
    rightScroll.appendChild(weaponHeading);
    rightScroll.appendChild(this.weaponsEl);

    const classHeading = document.createElement('div');
    classHeading.textContent = 'ROAD COMPANIONS';
    classHeading.style.cssText = `${STYLE.subtitle};margin-top:10px;`;
    rightScroll.appendChild(classHeading);
    this.buildClassList();
    rightScroll.appendChild(this.listEl);

    // The D2 attribute spender. Appended after the class list so the existing
    // TropicalHorror archetype picker and preview stay exactly where they were
    // — this is an addition to the panel, not a rearrangement of it.
    const allocatorHeading = document.createElement('div');
    allocatorHeading.textContent = 'CHARACTER SHEET';
    allocatorHeading.style.cssText = `${STYLE.subtitle};margin-top:12px;`;
    rightScroll.appendChild(allocatorHeading);
    const allocatorElement = this.allocator.getElement();
    if (allocatorElement) rightScroll.appendChild(allocatorElement);
    right.appendChild(rightScroll);

    const actions = document.createElement('div');
    actions.style.cssText = STYLE.actions;
    const enter = document.createElement('button');
    enter.type = 'button';
    enter.textContent = this.confirmationOnly ? 'ENTER WITH THIS CHARACTER' : 'ENTER THE FRONTIER';
    enter.style.cssText = `${STYLE.button};flex:1;background:#6b4f26;`;
    enter.addEventListener('click', () => this.confirm());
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
    // Bound after the subtree is attached so it covers the scroll regions and
    // the embedded attribute spender. The listener dies with the node when
    // `finish()` removes the root.
    this.stopWheelAtGate(root);

    this.mountPreview();
  }

  private confirm(): void {
    const archetype = getTropicalHorrorArchetype(this.selected);
    // Persist the D2 sheet only on confirm. The TropicalHorror archetype is
    // written to the state paths by applySelection() as the player browses,
    // but the character sheet is a commitment, so it is written once here.
    if (!this.confirmationOnly) this.allocator.commit();
    this.finish({
      archetypeId: archetype.id,
      displayName: archetype.displayName,
      classLabel: archetype.stats.classLabel,
    });
  }

  private finish(selection: AureliaCharacterSelection | null): void {
    // The preview canvas is returned to the identity panel so the next menu
    // render still has a live preview attached.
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
