/**
 * AureliaAttributeAllocator — the Diablo-2 attribute point spender.
 *
 * WHY THIS IS A PANEL AND NOT A SCREEN
 * ------------------------------------
 * The engine ALREADY has a Diablo-style character gate:
 * `AureliaCharacterSelect` (`aurelia-character-select`), invoked by
 * `GameLaunchCoordinator.runAureliaFrontierLaunch` via the existing
 * `openCharacterSelect` seam, and carrying a live 3D avatar preview from the
 * identity panel. Standing up a second full-screen creation overlay would be
 * exactly the "greenfield duplication" the milestone directive forbids: two
 * gates, two persistence keys, two cancel paths, and a player who could be
 * shown one while the other decided the loadout.
 *
 * So this module is deliberately NOT a screen. It is a self-contained panel
 * that `AureliaCharacterSelect` embeds in its right-hand column. It owns
 * exactly one thing — the 15 free D2 points — and reports changes through a
 * plain callback.
 *
 * PERSISTENCE
 * -----------
 * localStorage, not IndexedDB. The brief allows either. The payload is a single
 * ~200-byte JSON object written once on confirm, so IndexedDB's async
 * transaction machinery buys nothing and costs a second teardown path. The key
 * is versioned (`.v1`) so a future schema change migrates rather than misparses.
 *
 * Every read is UNTRUSTED: localStorage is user-editable, so the payload goes
 * through `isCharacterProfile()` before any field is read. A corrupt or
 * hand-edited save falls back to a fresh default sheet rather than crashing
 * the launch.
 *
 * `window` is used here, and that is correct. The engine's "no globals" axiom
 * governs *systems*; seven existing UI modules (`DockManager`,
 * `SettingsPanel`, `MenuIdentitySystem`, `DebugOverlay`, `NetGraph`,
 * `ServerBrowser`, `UICompositionCoordinator`) already read `localStorage` the
 * same way, each guarded by `typeof window` so the module stays importable
 * under the test runner's happy-dom environment.
 *
 * DISPOSAL
 * --------
 * Every listener goes through `track()`. `dispose()` drains the list and
 * removes the subtree. No path leaves a node or a handler behind.
 */

import { time as engineTime } from '@engine/0-foundation/foundation/EngineGlobals';
import {
  CHARACTER_GENDER_LABELS,
  CHARACTER_GENDERS,
  FRONTIER_ARCHETYPE_IDS,
  FRONTIER_ARCHETYPES,
  FRONTIER_ATTRIBUTE_POINTS,
  FRONTIER_PROFILE_STORAGE_KEY,
  FRONTIER_PROFILE_STORAGE_KEY_V1,
  RACE_IDS,
  RACE_PROFILES,
  VOCATION_IDS,
  VOCATION_PROFILES,
  raceGenderFor,
  deriveFrontierStats,
  getRemainingAttributePoints,
  readStoredCharacterProfile,
  sanitizeCharacterGender,
  sanitizeRaceId,
  sanitizeVocationId,
  type CharacterGender,
  type FrontierArchetypeId,
  type FrontierAttributeAllocation,
  type ICharacterProfile,
  type RaceId,
  type VocationId,
} from '../../2-systems/gameplay/systems/frontier/FrontierContracts';

// ─────────────────────────────────────────────────────────────────────────────
// Styling — matches AureliaCharacterSelect (Georgia, #8a6a32 / #7a5c2e)
// ─────────────────────────────────────────────────────────────────────────────

const STYLE = {
  root: 'display:flex;flex-direction:column;gap:10px;',
  heading: 'font-size:12px;letter-spacing:2px;color:#9c8f74;',
  archetypeRow: 'display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;',
  archetype: [
    'padding:7px 6px', 'text-align:center', 'cursor:pointer',
    'background:rgba(255,255,255,0.03)', 'border:1px solid #4a3a20',
    'border-radius:4px', 'color:#b3a68c', 'font-family:Georgia,serif', 'font-size:12px',
  ].join(';'),
  archetypeActive: 'border-color:#f2d06b;background:rgba(242,208,107,0.12);color:#f2d06b;',
  genderRow: 'display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;',
  gender: [
    'padding:7px 6px', 'text-align:center', 'cursor:pointer',
    'background:rgba(255,255,255,0.03)', 'border:1px solid #4a3a20',
    'border-radius:4px', 'color:#b3a68c', 'font-family:Georgia,serif', 'font-size:12px',
  ].join(';'),
  genderActive: 'border-color:#f2d06b;background:rgba(242,208,107,0.12);color:#f2d06b;',
  attrRow: 'display:grid;grid-template-columns:74px 1fr 30px 22px 22px;gap:6px;align-items:center;',
  attrLabel: 'font-size:11px;color:#a89b80;',
  attrValue: 'font-size:12px;color:#f2d06b;text-align:right;font-variant-numeric:tabular-nums;',
  stepButton: [
    'width:22px', 'height:22px', 'line-height:1', 'padding:0',
    'background:#5c4322', 'color:#f4e8cc', 'border:1px solid #8a6a32',
    'border-radius:3px', 'cursor:pointer', 'font-family:Georgia,serif', 'font-size:13px',
  ].join(';'),
  statGrid: 'display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;',
  statBox: 'padding:6px;background:rgba(255,255,255,0.04);border-radius:4px;',
  statKey: 'font-size:9px;color:#8d8570;letter-spacing:1px;',
  statValue: 'font-size:15px;color:#f7d15c;font-variant-numeric:tabular-nums;',
  points: 'font-size:11px;color:#9c8f74;text-align:right;',
  note: 'font-size:11px;color:#b9a877;min-height:14px;',
  hardcore: 'display:flex;align-items:center;gap:7px;font-size:12px;color:#e0d4b6;cursor:pointer;',
  nameInput: [
    'padding:5px 8px', 'background:rgba(255,255,255,0.05)', 'color:#e8dcc2',
    'border:1px solid #4a3a20', 'border-radius:3px', 'font-family:Georgia,serif',
    'font-size:12px', 'width:150px',
  ].join(';'),
} as const;

/** Inverse of `raceGenderFor` for the BUILD row: silhouette → race. */
const RACE_FOR_GENDER: Readonly<Record<CharacterGender, RaceId>> = {
  masculine: 'human_male',
  feminine: 'human_female',
  neutral: 'automaton',
  undead: 'undead',
};

const ATTRIBUTE_ROWS: ReadonlyArray<{ key: keyof FrontierAttributeAllocation; label: string }> = [
  { key: 'strength', label: 'Strength' },
  { key: 'dexterity', label: 'Dexterity' },
  { key: 'vitality', label: 'Vitality' },
  { key: 'energy', label: 'Energy' },
];

const STAT_KEYS = ['Health', 'Mana', 'Speed', 'Damage'] as const;

// ─────────────────────────────────────────────────────────────────────────────
// Profile persistence (module-level so the screen and the bootstrap agree)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Reads and validates the stored sheet. Returns null when absent, corrupt, or
 * from a future version — in every case the allocator falls back to defaults.
 *
 * THREE KEYS' WORTH OF CAREFULNESS, and each one is a way to lose a real character:
 *
 *   · v1 is read as a FALLBACK, not as an alternative. A player who has both keys has a
 *     v2 sheet, and falling back to v1 because it happened to parse would undo their
 *     newer choices.
 *   · a v1 sheet that IS read is immediately written forward and the v1 key dropped. A
 *     migration that leaves the old blob behind has not finished: both keys then coexist
 *     forever and the next read has to keep deciding between them.
 *   · a v2 blob that FAILS to parse or validate falls back to v1 before anything is
 *     deleted. This is the case the fallback exists for, and a version that removed both
 *     keys on this path would destroy a perfectly good save in exactly the situation where
 *     it is the only one left.
 *
 * Deletion, when it happens, is of the key that FAILED — never of a key that was never
 * read and might still be valid.
 */
export function loadFrontierCharacterProfile(): ICharacterProfile | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const currentRaw = window.localStorage.getItem(FRONTIER_PROFILE_STORAGE_KEY);
    const legacyRaw = window.localStorage.getItem(FRONTIER_PROFILE_STORAGE_KEY_V1);
    if (currentRaw === null && legacyRaw === null) return null;

    if (currentRaw !== null) {
      const profile = parseStoredProfile(currentRaw, FRONTIER_PROFILE_STORAGE_KEY);
      if (profile !== null) return profile;
      console.warn('[Aurelia] Stored character profile was unreadable; trying the legacy sheet.');
    }

    if (legacyRaw !== null) {
      const profile = parseStoredProfile(legacyRaw, FRONTIER_PROFILE_STORAGE_KEY_V1);
      if (profile !== null) {
        // MIGRATE FORWARD, THEN DROP THE SOURCE. In that order. The reverse order would
        // leave a window where a crash between the two costs the character entirely.
        saveFrontierCharacterProfile(profile);
        removeStorageKey(FRONTIER_PROFILE_STORAGE_KEY_V1);
        return profile;
      }
    }

    // Nothing readable under either key. Only now is a delete the right answer, and only
    // because both were read and both failed.
    console.warn('[Aurelia] No readable character profile under any key; recreating.');
    removeStorageKey(FRONTIER_PROFILE_STORAGE_KEY);
    removeStorageKey(FRONTIER_PROFILE_STORAGE_KEY_V1);
    return null;
  } catch (error) {
    // A malformed blob must not take down the launch. Drop only the CURRENT key: the
    // legacy one may still be a valid v1 sheet, and a thrown parse here most often means
    // the v2 blob is half-written rather than that the player never had a character.
    console.warn('[Aurelia] Stored character profile was unreadable; recreating.', error);
    removeStorageKey(FRONTIER_PROFILE_STORAGE_KEY);
    return null;
  }
}

/** Parse one raw blob. Returns null for unparseable, invalid or future-version data. */
function parseStoredProfile(raw: string, key: string): ICharacterProfile | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object') return null;
    return readStoredCharacterProfile(parsed);
  } catch (error) {
    console.warn(`[Aurelia] Character profile under ${key} is not valid JSON.`, error);
    return null;
  }
}

/** `removeItem` can throw when storage is disabled, and a throw here must not mask a result. */
function removeStorageKey(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    /* nothing to do; the key is already unreachable */
  }
}

/** Persists the sheet. A storage failure warns but never blocks the launch. */
export function saveFrontierCharacterProfile(profile: ICharacterProfile): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(FRONTIER_PROFILE_STORAGE_KEY, JSON.stringify(profile));
  } catch (error) {
    // Quota exceeded or storage disabled (private mode). The session still
    // plays; only the save is lost, so warn rather than block.
    console.warn('[Aurelia] Could not persist character profile.', error);
  }
}

/** Removes the stored sheet. Used by the admin panel's "new character". */
export function clearFrontierCharacterProfile(): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  removeStorageKey(FRONTIER_PROFILE_STORAGE_KEY);
  // The legacy key too. Otherwise "new character" removes the sheet the player is
  // looking at and the next read migrates the v1 blob straight back into existence.
  removeStorageKey(FRONTIER_PROFILE_STORAGE_KEY_V1);
  // "New character" means a character that has NOT been played, so the lock has to go with
  // the sheet. Leaving it behind is the one way this cache can be wrong: a fresh browser is
  // editable, and an admin who deliberately discarded a sheet would get a read-only screen
  // explaining that a character they just deleted cannot be changed.
  removeStorageKey(FRONTIER_PROFILE_LOCKED_KEY);
}

// ─────────────────────────────────────────────────────────────────────────────
// THE LOCK
// ─────────────────────────────────────────────────────────────────────────────
//
// A character is editable until it has been PLAYED, and the server owns that fact
// (`CharacterRecord.playedAt`). This is a CACHE of it, stored next to the sheet it protects
// because that is where every other reader of "what character does this player have" looks.
//
// WHY A CACHE AND NOT A FETCH
// --------------------------
// The screen is a DOM component built synchronously; making it do HTTP to learn whether its
// controls should be enabled is the wrong shape, and it would also be a second place that can
// disagree with the server. So the auth layer refreshes this on sign-in, and the join path
// refreshes it again whenever the server says `locked`. Two writers, one key, both meaning it.
//
// WHY THE FIRST LAUNCH IS THE INTERESTING CASE
// --------------------------------------------
// On a fresh browser this key is absent, so the screen opens editable. The player edits, hosts,
// and the coordinator gets `locked: true` back — the sheet is corrected AND this key is set, so
// from then on the screen is read-only with a reason. One silent revert on the very first
// launch, then never again. Closing that last one needs the sign-in fetch, which is why
// `AuthPlugin` asks the server before the menu is usable.
//
// OFFLINE IS NOT AN ERROR HERE. An absent key means "editable", which is the old behaviour, and
// a player who cannot reach the server cannot be told they are locked by the server. Guessing
// "locked" on a fetch failure would make the game unplayable offline for a reason the player
// could do nothing about.

const FRONTIER_PROFILE_LOCKED_KEY = 'aurelia.frontier.characterProfile.locked';

/** Has the server told us this character has been played? */
export function isFrontierCharacterLocked(): boolean {
  if (typeof window === 'undefined' || !window.localStorage) return false;
  try {
    return window.localStorage.getItem(FRONTIER_PROFILE_LOCKED_KEY) === '1';
  } catch {
    return false;
  }
}

/** Record the server's answer. Idempotent, and never throws: a locked screen beats a crash. */
export function setFrontierCharacterLocked(locked: boolean): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    if (locked) {
      window.localStorage.setItem(FRONTIER_PROFILE_LOCKED_KEY, '1');
    } else {
      window.localStorage.removeItem(FRONTIER_PROFILE_LOCKED_KEY);
    }
  } catch (error) {
    console.warn('[Aurelia] Could not persist the character lock.', error);
  }
}

// ─────────────────────────────────────────────────────────────────────────────

export class AureliaAttributeAllocator {
  private readonly root: HTMLDivElement | null;
  private readonly listeners: Array<() => void> = [];
  private disposed = false;

  private archetypeId: FrontierArchetypeId = 'ranger';
  private allocation: FrontierAttributeAllocation = { strength: 0, dexterity: 0, vitality: 0, energy: 0 };
  private hardcore = false;
  private name = 'Wayfarer';
  private gender: CharacterGender = 'neutral';
  // Pillar 1/3 state. Race drives the BUILD row through `raceGenderFor`;
  // vocation is the independent RP calling beside the Silkroad job.
  private raceId: RaceId = 'human_male';
  private vocationId: VocationId = 'vagabond';

  /** See `commit()` — the control state is a courtesy, the refusal to write is the rule. */
  private locked = false;
  private lockNotice: HTMLDivElement | null = null;

  // Cached nodes written during render, so a click never re-walks the subtree.
  private readonly archetypeButtons = new Map<FrontierArchetypeId, HTMLButtonElement>();
  private readonly genderButtons = new Map<CharacterGender, HTMLButtonElement>();
  private readonly raceButtons = new Map<RaceId, HTMLButtonElement>();
  private readonly vocationButtons = new Map<VocationId, HTMLButtonElement>();
  private vocationBlurb: HTMLDivElement | null = null;
  private readonly attrValues = new Map<keyof FrontierAttributeAllocation, HTMLDivElement>();
  private readonly statValues = new Map<string, HTMLDivElement>();
  private pointsLabel: HTMLDivElement | null = null;
  private noteElement: HTMLDivElement | null = null;
  private hardcoreInput: HTMLInputElement | null = null;
  private nameInput: HTMLInputElement | null = null;

  /**
   * @param sessionId recorded on the sheet for diagnostics.
   * @param onChange fires whenever the sheet changes, so the embedding screen
   *   can keep its own confirm button in sync. Allocates one object per change
   *   (a click), never per frame.
   */
  constructor(
    private readonly sessionId: string,
    private readonly onChange: ((profile: ICharacterProfile) => void) | null = null,
  ) {
    this.root = typeof document === 'undefined' ? null : this.buildDom();
    this.load();
  }

  /** The element to insert into the character-select panel. */
  getElement(): HTMLElement | null {
    return this.root;
  }

  /** The current sheet. Safe to call at any time; never null. */
  getProfile(): ICharacterProfile {
    const trimmed = this.name.trim();
    return {
      version: 2,
      name: trimmed.length > 0 ? trimmed.slice(0, 24) : FRONTIER_ARCHETYPES[this.archetypeId].label,
      archetypeId: this.archetypeId,
      allocation: { ...this.allocation },
      hardcore: this.hardcore,
      // The job is sworn at a settlement, never at character creation.
      jobId: 'neutral',
      gender: this.gender,
      raceId: this.raceId,
      vocationId: this.vocationId,
      createdAtMs: engineTime.now(),
      sessionId: this.sessionId,
    };
  }

  /**
 * Set the name from outside, for a caller that owns naming (a re-roll button).
   *
   * Goes through the field rather than the DOM on purpose: writing the input alone leaves
   * `this.name` stale, and the next render — which any attribute click triggers — puts the
   * old value straight back. The input is updated so the two never disagree on screen.
   */
  setName(name: string): void {
    const next = name.trim().slice(0, 24);
    if (next.length === 0) return;
    this.name = next;
    if (this.nameInput) this.nameInput.value = next;
    this.emit();
  }

  /**
   * Adopt a whole sheet from outside — the server's copy after `GET /auth/characters`.
   *
   * Mirrors `load()` field for field, but from the supplied profile instead of storage:
   * the server is the record, `localStorage` is the cache, so the authoritative copy wins
   * and the screen shows the character the player actually has. Unknown archetypes fall
   * back to ranger rather than throwing — a sheet from a newer server must degrade, not
   * break this client.
   */
  setProfile(profile: ICharacterProfile): void {
    const archetypeId: FrontierArchetypeId =
      (FRONTIER_ARCHETYPE_IDS as readonly string[]).includes(profile.archetypeId)
        ? profile.archetypeId
        : 'ranger';
    this.archetypeId = archetypeId;
    this.allocation = { ...profile.allocation };
    this.hardcore = profile.hardcore === true;
    this.name = profile.name.trim().slice(0, 24) || FRONTIER_ARCHETYPES[archetypeId].label;
    this.gender = sanitizeCharacterGender(profile.gender);
    this.raceId = sanitizeRaceId(profile.raceId);
    this.vocationId = sanitizeVocationId(profile.vocationId);
    if (this.hardcoreInput) this.hardcoreInput.checked = this.hardcore;
    if (this.nameInput) this.nameInput.value = this.name;
    this.render();
    this.emit();
  }

  /** Start a new sheet without persisting it over the currently saved character. */
  resetToDefaults(): void {
    this.archetypeId = 'ranger';
    this.allocation = { ...FRONTIER_ARCHETYPES.ranger.baseAllocation };
    this.hardcore = false;
    this.name = FRONTIER_ARCHETYPES.ranger.label;
    this.gender = 'neutral';
    this.raceId = 'human_male';
    this.vocationId = 'vagabond';
    if (this.hardcoreInput) this.hardcoreInput.checked = false;
    if (this.nameInput) this.nameInput.value = this.name;
    this.render();
    this.emit();
  }

  /** Persists the sheet immediately. Called by the embedding screen on confirm. */
  commit(): ICharacterProfile {
    const profile = this.getProfile();

    // A LOCKED CHARACTER IS NOT WRITTEN. This is the load-bearing line of the whole lock on
    // this side, and the failure it prevents is the one that started all of it.
    //
    // `MultiplayerRuntimeCoordinator.stageOwnedCharacter` reads the sheet from here and posts it
    // as the seed. If a read-only allocator still wrote its (edited) copy on confirm, every join
    // would re-post an edit the server refuses, the coordinator would write the server's sheet
    // back, and the player would watch their character snap back every single time they pressed
    // the button. Disabling the controls prevents that by hand; refusing the write makes it
    // impossible, which is the difference between a UI convention and a rule.
    if (this.locked) {
      // Returns the COMMITTED sheet, not the edited one, so a caller that displays the result
      // shows the character the player actually has rather than the one they just typed.
      const committed = loadFrontierCharacterProfile();
      return committed ?? profile;
    }

    saveFrontierCharacterProfile(profile);
    return profile;
  }

  /**
   * Enable or disable editing, and say why when disabled.
   *
   * Called by the embedding screen on open from `isFrontierCharacterLocked()`. NOT called by the
   * allocator itself: it must not read its own lock from storage, because that would make the
   * control's enabled state depend on a cache the allocator also writes, and a component that
   * both owns and consults a value cannot be reasoned about.
   */
  setLocked(locked: boolean): void {
    if (this.locked === locked) return;
    this.locked = locked;
    if (locked) {
      // Adopt the committed sheet on the way IN, so the screen does not open showing the
      // player's rejected edit and then revert under them a moment later. Two different things
      // on screen at once is worse than either.
      const committed = loadFrontierCharacterProfile();
      if (committed) {
        this.name = committed.name;
        this.archetypeId = committed.archetypeId;
        this.allocation = { ...committed.allocation };
        this.hardcore = committed.hardcore;
        this.gender = committed.gender;
        this.raceId = sanitizeRaceId(committed.raceId);
        this.vocationId = sanitizeVocationId(committed.vocationId);
        if (this.nameInput) this.nameInput.value = committed.name;
      }
    }
    this.applyLockToControls();
    this.render();
  }

  /** Is this allocator refusing edits? Read by the embedding screen for its own buttons. */
  isLocked(): boolean {
    return this.locked;
  }

  /**
   * Put the DOM into read-only mode.
   *
   * EVERY interactive control, found by selector rather than by remembering the handles.
   *
   * The first version disabled `archetypeButtons`, `genderButtons` and `nameInput` — the three
   * the private fields happened to hold — and the test caught that the attribute steppers, the
   * hardcore checkbox and the autofill button were all still live. A player could stand there
   * permadeath-checking and re-rolling points against a sheet the server would refuse, and
   * `commit()` would silently discard every one of them. Enumerating controls means the next
   * control added to this panel is covered without anyone remembering to add it here, which is
   * the only version of this that survives.
   *
   * `disabled` rather than a guard in the handler: a control that looks live and does nothing is
   * exactly what this whole change exists to remove, and a player cannot tell "locked" from
   * "broken" by looking.
   */
  private applyLockToControls(): void {
    if (this.locked && !this.lockNotice && this.root) {
      const notice = document.createElement('div');
      notice.className = 'aurelia-lock-notice';
      notice.textContent = 'This character has already entered the frontier and cannot be changed.';
      this.root.insertBefore(notice, this.root.firstChild);
      this.lockNotice = notice;
    } else if (!this.locked && this.lockNotice) {
      this.lockNotice.remove();
      this.lockNotice = null;
    }

    const controls = this.root?.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement>(
      'button, input, select, textarea',
    );
    if (!controls) return;
    for (const control of Array.from(controls)) {
      control.disabled = this.locked;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const remove of this.listeners) remove();
    this.listeners.length = 0;
    this.archetypeButtons.clear();
    this.genderButtons.clear();
    this.raceButtons.clear();
    this.vocationButtons.clear();
    this.attrValues.clear();
    this.statValues.clear();
    this.root?.remove();
  }

  // ── State ──────────────────────────────────────────────────────────────

  /** Restores the stored sheet, or seeds a default one. */
  private load(): void {
    const stored = loadFrontierCharacterProfile();
    const archetypeId: FrontierArchetypeId =
      stored && (FRONTIER_ARCHETYPE_IDS as readonly string[]).includes(stored.archetypeId)
        ? stored.archetypeId
        : 'ranger';
    this.archetypeId = archetypeId;
    this.allocation = stored
      ? { ...stored.allocation }
      : { ...FRONTIER_ARCHETYPES[archetypeId].baseAllocation };
    this.hardcore = stored?.hardcore ?? false;
    this.name = stored?.name ?? FRONTIER_ARCHETYPES[archetypeId].label;
    // `sanitizeCharacterGender` rather than `?? 'neutral'`, so a hand-edited save that
    // says something else still lands on a real value instead of a string that no switch
    // anywhere will match.
    this.gender = stored ? sanitizeCharacterGender(stored.gender) : 'neutral';
    this.raceId = sanitizeRaceId(stored?.raceId);
    this.vocationId = sanitizeVocationId(stored?.vocationId);
    if (this.hardcoreInput) this.hardcoreInput.checked = this.hardcore;
    if (this.nameInput) this.nameInput.value = this.name;
    this.render();
  }

  private setGender(gender: CharacterGender): void {
    if (this.gender === gender) return;
    this.gender = gender;
    // The silhouette IS the race's body plan: picking a build re-derives the
    // race instead of leaving a masculine automaton on the sheet.
    this.raceId = RACE_FOR_GENDER[gender];
    this.render();
    this.emit();
  }

  /** Pillar 1: race drives the silhouette branch (one mapping, in contracts). */
  private setRace(raceId: RaceId): void {
    if (this.raceId === raceId) return;
    this.raceId = raceId;
    this.gender = raceGenderFor(raceId);
    this.render();
    this.emit();
  }

  /** Pillar 3: the RP calling. Independent of the Silkroad job (sworn later). */
  private setVocation(vocationId: VocationId): void {
    if (this.vocationId === vocationId) return;
    this.vocationId = vocationId;
    this.render();
    this.emit();
  }

  private setArchetype(archetypeId: FrontierArchetypeId): void {
    if (this.archetypeId === archetypeId) return;
    this.archetypeId = archetypeId;
    // Re-base on archetype switch. The free points are spent ON TOP of the
    // base, so a player who invested points into a Ranger does not silently
    // carry a Vanguard's allocation forward.
    this.allocation = { ...FRONTIER_ARCHETYPES[archetypeId].baseAllocation };
    this.setNote('');
    this.render();
    this.emit();
  }

  /**
   * Moves one point into `key`, taken from the largest other pool.
   *
   * Spending is not "decrement a free counter": with four attributes sharing a
   * pool, taking from the largest keeps the sheet balanced and matches the D2
   * UI. A player who wants a specific distribution uses the minus buttons.
   */
  private spendPoint(key: keyof FrontierAttributeAllocation): void {
    if (getRemainingAttributePoints(this.allocation) <= 0) {
      this.setNote('No attribute points remain.');
      return;
    }
    const source = this.findLargestOtherKey(key);
    if (!source) {
      this.setNote('Every other attribute is already at zero.');
      return;
    }
    this.allocation[source] = Math.max(0, this.allocation[source] - 1);
    this.allocation[key] += 1;
    this.setNote('');
    this.render();
    this.emit();
  }

  /** Refunds a point, floored at the archetype's base allocation. */
  private refundPoint(key: keyof FrontierAttributeAllocation): void {
    const base = FRONTIER_ARCHETYPES[this.archetypeId].baseAllocation;
    if (this.allocation[key] <= base[key]) {
      const label = ATTRIBUTE_ROWS.find((row) => row.key === key)?.label ?? key;
      this.setNote(`${label} is at its base value.`);
      return;
    }
    this.allocation[key] -= 1;
    this.setNote('');
    this.render();
    this.emit();
  }

  private findLargestOtherKey(exclude: keyof FrontierAttributeAllocation): keyof FrontierAttributeAllocation | null {
    let best: keyof FrontierAttributeAllocation | null = null;
    let bestValue = -1;
    for (const row of ATTRIBUTE_ROWS) {
      if (row.key === exclude) continue;
      const value = this.allocation[row.key];
      if (value > bestValue) {
        bestValue = value;
        best = row.key;
      }
    }
    return bestValue > 0 ? best : null;
  }

  /** Spends the free points round-robin. Deterministic, so it can be re-rolled. */
  private autoFill(): void {
    const base = FRONTIER_ARCHETYPES[this.archetypeId].baseAllocation;
    this.allocation = { ...base };
    let remaining = FRONTIER_ATTRIBUTE_POINTS;
    let index = 0;
    while (remaining > 0) {
      const row = ATTRIBUTE_ROWS[index % ATTRIBUTE_ROWS.length];
      this.allocation[row.key] += 1;
      remaining -= 1;
      index += 1;
    }
    this.setNote('');
    this.render();
    this.emit();
  }

  private emit(): void {
    this.onChange?.(this.getProfile());
  }

  private setNote(message: string): void {
    if (this.noteElement) this.noteElement.textContent = message;
  }

  // ── DOM ────────────────────────────────────────────────────────────────

  private buildDom(): HTMLDivElement {
    const root = document.createElement('div');
    root.id = 'aurelia-attribute-allocator';
    root.style.cssText = STYLE.root;

    const archetypeHeading = document.createElement('div');
    archetypeHeading.textContent = 'ARCHETYPE';
    archetypeHeading.style.cssText = STYLE.heading;
    root.appendChild(archetypeHeading);

    const archetypeRow = document.createElement('div');
    archetypeRow.style.cssText = STYLE.archetypeRow;
    for (const id of FRONTIER_ARCHETYPE_IDS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = FRONTIER_ARCHETYPES[id].label;
      button.style.cssText = STYLE.archetype;
      button.title = FRONTIER_ARCHETYPES[id].blurb;
      this.track(button, 'click', () => this.setArchetype(id));
      archetypeRow.appendChild(button);
      this.archetypeButtons.set(id, button);
    }
    root.appendChild(archetypeRow);

    // Pillar 1 — RACE. Picking one re-derives the BUILD row below through
    // `raceGenderFor`; the two rows are one choice seen from two sides, and
    // `setGender` reverse-derives the race so they can never disagree.
    const raceHeading = document.createElement('div');
    raceHeading.textContent = 'RACE';
    raceHeading.style.cssText = STYLE.heading;
    root.appendChild(raceHeading);

    const raceRow = document.createElement('div');
    raceRow.style.cssText = STYLE.genderRow;
    for (const raceId of RACE_IDS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = RACE_PROFILES[raceId].label;
      button.style.cssText = STYLE.gender;
      button.title = RACE_PROFILES[raceId].blurb;
      this.track(button, 'click', () => this.setRace(raceId));
      raceRow.appendChild(button);
      this.raceButtons.set(raceId, button);
    }
    root.appendChild(raceRow);

    const genderHeading = document.createElement('div');
    genderHeading.textContent = 'BUILD';
    genderHeading.style.cssText = STYLE.heading;
    root.appendChild(genderHeading);

    // Next to the class, not buried at the bottom: it is half of "who is this
    // character", and a player who has to scroll past fifteen attribute points to reach
    // the other half of their own identity has been handed a settings page.
    const genderRow = document.createElement('div');
    genderRow.style.cssText = STYLE.genderRow;
    for (const gender of CHARACTER_GENDERS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = CHARACTER_GENDER_LABELS[gender];
      button.style.cssText = STYLE.gender;
      this.track(button, 'click', () => this.setGender(gender));
      genderRow.appendChild(button);
      this.genderButtons.set(gender, button);
    }
    root.appendChild(genderRow);

    // Pillar 3 — VOCATION (Profilierung). The blurb line under the row is the
    // RP-ability summary; it re-renders with the selection so the player
    // reads what the calling DOES, not just its name.
    const vocationHeading = document.createElement('div');
    vocationHeading.textContent = 'VOCATION';
    vocationHeading.style.cssText = STYLE.heading;
    root.appendChild(vocationHeading);

    const vocationRow = document.createElement('div');
    vocationRow.style.cssText = STYLE.genderRow;
    for (const vocationId of VOCATION_IDS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = VOCATION_PROFILES[vocationId].label;
      button.style.cssText = STYLE.gender;
      button.title = VOCATION_PROFILES[vocationId].blurb;
      this.track(button, 'click', () => this.setVocation(vocationId));
      vocationRow.appendChild(button);
      this.vocationButtons.set(vocationId, button);
    }
    root.appendChild(vocationRow);

    const vocationBlurb = document.createElement('div');
    vocationBlurb.style.cssText = 'font-size:11px;color:#9d9683;line-height:1.5;min-height:28px;';
    root.appendChild(vocationBlurb);
    this.vocationBlurb = vocationBlurb;

    const attrHeading = document.createElement('div');
    attrHeading.textContent = `ATTRIBUTES — ${FRONTIER_ATTRIBUTE_POINTS} POINTS`;
    attrHeading.style.cssText = STYLE.heading;
    root.appendChild(attrHeading);

    for (const row of ATTRIBUTE_ROWS) {
      const wrapper = document.createElement('div');
      wrapper.style.cssText = STYLE.attrRow;

      const label = document.createElement('div');
      label.textContent = row.label;
      label.style.cssText = STYLE.attrLabel;
      wrapper.appendChild(label);

      const track = document.createElement('div');
      track.style.cssText = [
        'position:relative', 'height:6px', 'border-radius:3px',
        'background:rgba(255,255,255,0.08)', 'overflow:hidden',
      ].join(';');
      const fill = document.createElement('div');
      // Tagged so render() can resize it without a per-render querySelector.
      fill.dataset.attrBar = row.key;
      fill.style.cssText = [
        'position:absolute', 'left:0', 'top:0', 'height:100%', 'width:0%',
        'background:linear-gradient(90deg,#8a6a32,#f2d06b)', 'transition:width 140ms ease',
      ].join(';');
      track.appendChild(fill);
      wrapper.appendChild(track);

      const value = document.createElement('div');
      value.style.cssText = STYLE.attrValue;
      wrapper.appendChild(value);
      this.attrValues.set(row.key, value);

      const minus = document.createElement('button');
      minus.type = 'button';
      minus.textContent = '−';
      minus.style.cssText = STYLE.stepButton;
      this.track(minus, 'click', () => this.refundPoint(row.key));
      wrapper.appendChild(minus);

      const plus = document.createElement('button');
      plus.type = 'button';
      plus.textContent = '+';
      plus.style.cssText = STYLE.stepButton;
      this.track(plus, 'click', () => this.spendPoint(row.key));
      wrapper.appendChild(plus);

      root.appendChild(wrapper);
    }

    const points = document.createElement('div');
    points.style.cssText = STYLE.points;
    root.appendChild(points);
    this.pointsLabel = points;

    const statHeading = document.createElement('div');
    statHeading.textContent = 'RESULTING PROFILE';
    statHeading.style.cssText = STYLE.heading;
    root.appendChild(statHeading);

    const statGrid = document.createElement('div');
    statGrid.style.cssText = STYLE.statGrid;
    for (const key of STAT_KEYS) {
      const box = document.createElement('div');
      box.style.cssText = STYLE.statBox;
      const label = document.createElement('div');
      label.textContent = key.toUpperCase();
      label.style.cssText = STYLE.statKey;
      box.appendChild(label);
      const value = document.createElement('div');
      value.style.cssText = STYLE.statValue;
      box.appendChild(value);
      statGrid.appendChild(box);
      this.statValues.set(key, value);
    }
    root.appendChild(statGrid);

    const loadout = document.createElement('div');
    loadout.style.cssText = 'font-size:11px;color:#9d9683;line-height:1.5;';
    root.appendChild(loadout);
    this.statValues.set('loadout', loadout);

    const options = document.createElement('div');
    options.style.cssText = 'display:flex;gap:14px;align-items:center;flex-wrap:wrap;';

    const nameLabel = document.createElement('label');
    nameLabel.style.cssText = 'display:flex;gap:6px;align-items:center;font-size:12px;color:#e0d4b6;';
    const nameCaption = document.createElement('span');
    nameCaption.textContent = 'Name';
    nameLabel.appendChild(nameCaption);
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.maxLength = 24;
    nameInput.style.cssText = STYLE.nameInput;
    this.track(nameInput, 'input', () => {
      this.name = nameInput.value;
    });
    nameLabel.appendChild(nameInput);
    options.appendChild(nameLabel);
    this.nameInput = nameInput;

    const hardcoreLabel = document.createElement('label');
    hardcoreLabel.style.cssText = STYLE.hardcore;
    const hardcoreInput = document.createElement('input');
    hardcoreInput.type = 'checkbox';
    this.track(hardcoreInput, 'change', () => {
      this.hardcore = hardcoreInput.checked;
      this.setNote(
        this.hardcore ? 'Hardcore: this character sheet is permanent.' : '',
      );
    });
    hardcoreLabel.appendChild(hardcoreInput);
    const hardcoreText = document.createElement('span');
    hardcoreText.textContent = 'Hardcore (permadeath)';
    hardcoreLabel.appendChild(hardcoreText);
    options.appendChild(hardcoreLabel);
    this.hardcoreInput = hardcoreInput;

    const autoFillButton = document.createElement('button');
    autoFillButton.type = 'button';
    autoFillButton.textContent = 'Auto-fill';
    autoFillButton.style.cssText = [
      'padding:4px 9px', 'background:#5c4322', 'color:#f4e8cc',
      'border:1px solid #8a6a32', 'border-radius:3px', 'cursor:pointer',
      'font-family:Georgia,serif', 'font-size:11px',
    ].join(';');
    this.track(autoFillButton, 'click', () => this.autoFill());
    options.appendChild(autoFillButton);

    root.appendChild(options);

    const note = document.createElement('div');
    note.style.cssText = STYLE.note;
    root.appendChild(note);
    this.noteElement = note;

    return root;
  }

  /** Re-renders the data-bound nodes. Runs on clicks only, never per frame. */
  private render(): void {
    const archetype = FRONTIER_ARCHETYPES[this.archetypeId];

    for (const [id, button] of this.archetypeButtons) {
      button.style.cssText = id === this.archetypeId
        ? `${STYLE.archetype};${STYLE.archetypeActive}`
        : STYLE.archetype;
    }

    for (const [gender, button] of this.genderButtons) {
      button.style.cssText = gender === this.gender
        ? `${STYLE.gender};${STYLE.genderActive}`
        : STYLE.gender;
    }

    for (const [raceId, button] of this.raceButtons) {
      button.style.cssText = raceId === this.raceId
        ? `${STYLE.gender};${STYLE.genderActive}`
        : STYLE.gender;
    }

    for (const [vocationId, button] of this.vocationButtons) {
      button.style.cssText = vocationId === this.vocationId
        ? `${STYLE.gender};${STYLE.genderActive}`
        : STYLE.gender;
    }
    if (this.vocationBlurb) {
      this.vocationBlurb.textContent = VOCATION_PROFILES[this.vocationId].blurb;
    }

    for (const row of ATTRIBUTE_ROWS) {
      const value = this.attrValues.get(row.key);
      if (value) value.textContent = String(this.allocation[row.key]);
      const bar = this.root?.querySelector<HTMLElement>(`[data-attr-bar="${row.key}"]`);
      if (bar) {
        // Normalised against a generous ceiling so the bar is a readable
        // relative signal rather than a misleading "percent of maximum".
        bar.style.width = `${Math.min(100, (this.allocation[row.key] / 60) * 100).toFixed(1)}%`;
      }
    }

    const remaining = getRemainingAttributePoints(this.allocation);
    if (this.pointsLabel) {
      this.pointsLabel.textContent = remaining > 0
        ? `${remaining} point${remaining === 1 ? '' : 's'} remaining`
        : 'All points allocated';
    }

    // The preview comes from the SAME derivation the runtime applies, so these
    // numbers cannot disagree with the numbers the player actually gets.
    const derived = deriveFrontierStats(archetype, this.allocation);
    this.setStat('Health', String(derived.maxHealth));
    this.setStat('Mana', String(derived.maxMana));
    this.setStat('Speed', derived.moveSpeed.toFixed(2));
    this.setStat('Damage', `${Math.round(derived.damageMultiplier * 100)}%`);

    const loadout = this.statValues.get('loadout');
    if (loadout) {
      const items = archetype.startItems.map((item) => item.label).join(' · ');
      loadout.textContent = `${items}. Skill: ${archetype.signatureAbilityLabel}.`;
    }
  }

  private setStat(key: string, value: string): void {
    const node = this.statValues.get(key);
    if (node) node.textContent = value;
  }

  /** Registers a listener and its inverse for `dispose()`. */
  private track(target: EventTarget, type: string, handler: EventListener): void {
    target.addEventListener(type, handler);
    this.listeners.push(() => target.removeEventListener(type, handler));
  }
}
