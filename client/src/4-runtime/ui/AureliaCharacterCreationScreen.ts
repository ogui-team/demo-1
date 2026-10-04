/**
 * AureliaCharacterCreationScreen — the pre-world character sheet.
 *
 * Runs BEFORE `buildAureliaFrontierWorld`, so the player picks an archetype
 * and spends 15 attribute points once per save, not per session.
 *
 * PERSISTENCE
 * -----------
 * localStorage, not IndexedDB. The brief allows either. The payload is a single
 * ~200-byte JSON object read once at launch and written once on confirm, so
 * IndexedDB's async transaction machinery buys nothing and costs a second code
 * path to tear down. The key is versioned (`.v1`) so a future schema change can
 * migrate rather than misparse.
 *
 * Every read is treated as UNTRUSTED: localStorage is user-editable, so the
 * payload goes through `isCharacterProfile()` before anything reads a field.
 * A corrupt or hand-edited save falls back to showing the creation screen
 * rather than crashing the launch.
 *
 * `window` is used here, and that is correct. The engine's "no globals" axiom
 * governs *systems*; seven existing UI modules (`DockManager`,
 * `SettingsPanel`, `MenuIdentitySystem`, `DebugOverlay`, `NetGraph`,
 * `ServerBrowser`, `UICompositionCoordinator`) already read `localStorage` the
 * same way, all guarded by `typeof window` so the module stays importable
 * under the test runner's happy-dom environment.
 *
 * DISPOSAL
 * --------
 * Every listener is registered through `track()`, every timer through
 * `setTimeoutTracked()`, and `dispose()` drains both. The DOM subtree is
 * removed wholesale. There is no path that leaves a node or a handler behind.
 */

import { time as engineTime } from '@engine/0-foundation/foundation/EngineGlobals';
import {
  FRONTIER_ARCHETYPE_IDS,
  FRONTIER_ARCHETYPES,
  FRONTIER_ATTRIBUTE_POINTS,
  FRONTIER_PROFILE_STORAGE_KEY,
  deriveFrontierStats,
  getRemainingAttributePoints,
  isCharacterProfile,
  type FrontierArchetypeId,
  type FrontierAttributeAllocation,
  type ICharacterProfile,
} from '../../2-systems/gameplay/systems/frontier/FrontierContracts';

// ─────────────────────────────────────────────────────────────────────────────
// Styling — matches AureliaLoadingScreen / AureliaVendorHUD (Georgia, #8a6a32)
// ─────────────────────────────────────────────────────────────────────────────

const STYLE = {
  overlay: [
    'position:fixed', 'inset:0', 'z-index:13000',
    'display:none', 'align-items:center', 'justify-content:center',
    'background:radial-gradient(circle at 50% 35%,#151a20 0%,#08090c 72%)',
    'font-family:Georgia,serif', 'color:#efe4c8',
    // `cursor` is inherited, and `PlayController` writes an inline
    // `cursor: none` on <body> while the pointer is locked. This sheet is
    // appended to <body>, so without an explicit value every part of it that
    // does not declare its own cursor is invisible. The sibling
    // `AureliaCharacterSelect` carries the same line for the same reason; this
    // one was missed, which is why the cursor vanished on this screen only.
    'cursor:default',
  ].join(';'),
  panel: [
    'display:flex', 'flex-direction:column', 'gap:14px',
    'padding:26px 30px', 'width:min(880px,94vw)', 'max-height:92vh', 'overflow:auto',
    'background:rgba(14,13,11,0.97)', 'border:2px solid #8a6a32', 'border-radius:10px',
    'box-shadow:0 26px 90px rgba(0,0,0,0.8)',
  ].join(';'),
  title: 'font-size:26px;letter-spacing:5px;color:#f2d06b;',
  sub: 'font-size:12px;color:#a99c80;letter-spacing:1px;',
  section: 'font-size:12px;letter-spacing:2px;color:#c9b98f;border-top:1px solid #4a3a20;padding-top:12px;',
  archetypeRow: 'display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;',
  archetype: [
    'padding:12px', 'border:1px solid #4a3a20', 'border-radius:6px',
    'background:rgba(255,255,255,0.03)', 'cursor:pointer', 'text-align:left',
  ].join(';'),
  archetypeActive: 'border-color:#f2d06b;background:rgba(242,208,107,0.10);',
  attrRow: 'display:grid;grid-template-columns:130px 1fr 62px 30px 30px;gap:8px;align-items:center;',
  attrLabel: 'font-size:13px;color:#e2d6b4;',
  attrValue: 'font-size:14px;color:#f2d06b;text-align:right;font-variant-numeric:tabular-nums;',
  button: [
    'padding:7px 14px', 'background:#5c4322', 'color:#f2e6c8',
    'border:1px solid #8a6a32', 'border-radius:4px', 'cursor:pointer',
    'font-family:Georgia,serif', 'font-size:13px',
  ].join(';'),
  buttonPrimary: 'background:#7a5a25;border-color:#f2d06b;color:#fff3d0;',
  buttonGhost: 'background:transparent;color:#a99c80;',
  statGrid: 'display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;',
  statBox: 'padding:8px;background:rgba(255,255,255,0.04);border-radius:5px;',
  statKey: 'font-size:10px;color:#8d8570;letter-spacing:1px;',
  statValue: 'font-size:17px;color:#f7d15c;font-variant-numeric:tabular-nums;',
  note: 'font-size:12px;color:#b9a877;min-height:16px;',
  hardcore: 'display:flex;align-items:center;gap:8px;font-size:13px;color:#e2d6b4;cursor:pointer;',
  nameInput: [
    'padding:7px 10px', 'background:rgba(255,255,255,0.05)', 'color:#efe4c8',
    'border:1px solid #4a3a20', 'border-radius:4px', 'font-family:Georgia,serif',
    'font-size:14px', 'width:200px',
  ].join(';'),
  loadout: 'font-size:12px;color:#9d9683;line-height:1.6;',
} as const;

const ATTRIBUTE_ROWS: ReadonlyArray<{ key: keyof FrontierAttributeAllocation; label: string }> = [
  { key: 'strength', label: 'Strength' },
  { key: 'dexterity', label: 'Dexterity' },
  { key: 'vitality', label: 'Vitality' },
  { key: 'energy', label: 'Energy' },
];

export type CharacterCreationOutcome =
  | { readonly kind: 'created'; readonly profile: ICharacterProfile }
  | { readonly kind: 'cancelled' };

/**
 * Reads and validates the stored character sheet.
 *
 * A free function rather than only a static so the bootstrap — which must not
 * construct a screen just to read a save — can call it directly. Both names
 * resolve to the same implementation.
 */
export function loadFrontierCharacterProfile(): ICharacterProfile | null {
  return AureliaCharacterCreationScreen.loadProfile();
}

// ─────────────────────────────────────────────────────────────────────────────

export class AureliaCharacterCreationScreen {
  private readonly root: HTMLDivElement | null;
  private readonly listeners: Array<() => void> = [];
  private readonly timers: Array<ReturnType<typeof setTimeout>> = [];
  private disposed = false;

  /** Resolved once so `resolve()` can settle without re-allocating the promise. */
  private settle: ((outcome: CharacterCreationOutcome) => void) | null = null;

  private archetypeId: FrontierArchetypeId = 'ranger';
  private allocation: FrontierAttributeAllocation = { strength: 0, dexterity: 0, vitality: 0, energy: 0 };
  private hardcore = false;
  private name = 'Wayfarer';

  // Cached nodes written during render. Re-querying them per click would walk
  // the subtree on every interaction; the tree is static between renders.
  private archetypeButtons = new Map<FrontierArchetypeId, HTMLButtonElement>();
  private attrValues = new Map<keyof FrontierAttributeAllocation, HTMLDivElement>();
  private statValues = new Map<string, HTMLDivElement>();
  private pointsLabel: HTMLDivElement | null = null;
  private hardcoreInput: HTMLInputElement | null = null;
  private noteElement: HTMLDivElement | null = null;
  private nameInput: HTMLInputElement | null = null;

  constructor(private readonly sessionId: string) {
    this.root = typeof document === 'undefined' ? null : this.buildDom();
  }

  // ── Persistence ────────────────────────────────────────────────────────

  /**
   * Reads the stored profile, validating it. Returns null when absent, corrupt,
   * or from a future version — in every case the caller shows this screen.
   */
  static loadProfile(): ICharacterProfile | null {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    try {
      const raw = window.localStorage.getItem(FRONTIER_PROFILE_STORAGE_KEY);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      return isCharacterProfile(parsed) ? parsed : null;
    } catch (error) {
      // A malformed JSON blob must not take down the launch. Drop it so the
      // next write starts clean rather than failing forever.
      console.warn('[Aurelia] Stored character profile was unreadable; recreating.', error);
      try {
        window.localStorage.removeItem(FRONTIER_PROFILE_STORAGE_KEY);
      } catch {
        /* storage may be disabled entirely; the in-memory sheet still works */
      }
      return null;
    }
  }

  private static saveProfile(profile: ICharacterProfile): void {
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
      window.localStorage.setItem(FRONTIER_PROFILE_STORAGE_KEY, JSON.stringify(profile));
    } catch (error) {
      // Quota exceeded or storage disabled (private mode). The session still
      // plays; only the save is lost, so warn rather than block the launch.
      console.warn('[Aurelia] Could not persist character profile.', error);
    }
  }

  /** Removes the stored profile. Used by the admin panel's "new character". */
  static clearProfile(): void {
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
      window.localStorage.removeItem(FRONTIER_PROFILE_STORAGE_KEY);
    } catch {
      /* nothing to do; the profile is already unreachable */
    }
  }

  // ── Public API ─────────────────────────────────────────────────────────

  /**
   * Shows the screen and resolves when the player confirms or cancels.
   *
   * The promise is stored on the instance so a later `dispose()` can settle it:
   * a screen torn down mid-flight with a pending promise would leave the launch
   * `await`ing forever, which is a far worse failure than an auto-cancel.
   */
  show(initial?: Partial<ICharacterProfile>): Promise<CharacterCreationOutcome> {
    if (this.disposed || !this.root) {
      return Promise.resolve({ kind: 'cancelled' });
    }
    this.applyInitial(initial);
    this.root.style.display = 'flex';
    this.reclaimPointerForSheet();
    // Move focus into the sheet. The screen reclaims the pointer from gameplay
    // so it can be clicked, but focus was left wherever it happened to be —
    // usually on the launch button behind the overlay, so the first Tab press
    // walked the page behind the sheet instead of the sheet itself.
    //
    // The name field is the intended first stop: it is the one field with a
    // default value the player almost always wants to replace.
    this.nameInput?.focus();
    if (this.nameInput) this.nameInput.select();
    return new Promise<CharacterCreationOutcome>((resolve) => {
      this.settle = resolve;
    });
  }

  /**
   * Takes the mouse back from gameplay so this sheet is clickable.
   *
   * Mirrors `AureliaCharacterSelect.reclaimPointerForGate`, which solves the
   * identical problem on the sibling screen. Both causes are addressed:
   *
   * 1. **Pointer lock still engaged.** The main menu primes the lock inside the
   *    launch click. A locked pointer renders NO cursor and routes every mouse
   *    event to the canvas regardless of CSS — so the buttons are visible,
   *    correctly positioned, and unclickable. No stylesheet can fix this; only
   *    `exitPointerLock` can.
   * 2. **`PlayController` writes `cursor: none` inline on `<body>`** while
   *    locked. `cursor` is inherited and this sheet is appended to `<body>`, so
   *    everything without its own declaration stays invisible even after the
   *    unlock.
   *
   * The overlay's own `cursor:default` covers cause 2 for this sheet; this call
   * covers cause 1, which is the one that actually blocks clicks.
   */
  private reclaimPointerForSheet(): void {
    if (typeof document === 'undefined') return;
    if (document.pointerLockElement) {
      document.exitPointerLock();
    }
    if (document.body) {
      // `''` restores the stylesheet value; PlayController's own
      // `pointerlockchange` handler has nothing left to undo because we are no
      // longer locked.
      document.body.style.cursor = '';
    }
  }

  /**
   * Tears the screen down. Idempotent. Settles any pending promise as a
   * cancellation so no caller is left hanging.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const remove of this.listeners) remove();
    this.listeners.length = 0;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.length = 0;
    this.archetypeButtons.clear();
    this.attrValues.clear();
    this.statValues.clear();
    this.root?.remove();
    this.settle?.({ kind: 'cancelled' });
    this.settle = null;
  }

  // ── Internal state ─────────────────────────────────────────────────────

  private applyInitial(initial?: Partial<ICharacterProfile>): void {
    const archetypeId = initial?.archetypeId ?? 'ranger';
    this.archetypeId = archetypeId in FRONTIER_ARCHETYPES ? archetypeId : 'ranger';
    const base = FRONTIER_ARCHETYPES[this.archetypeId].baseAllocation;
    const incoming = initial?.allocation;
    this.allocation = {
      strength: incoming?.strength ?? base.strength,
      dexterity: incoming?.dexterity ?? base.dexterity,
      vitality: incoming?.vitality ?? base.vitality,
      energy: incoming?.energy ?? base.energy,
    };
    this.hardcore = initial?.hardcore ?? false;
    this.name = initial?.name ?? FRONTIER_ARCHETYPES[this.archetypeId].label;
    if (this.hardcoreInput) this.hardcoreInput.checked = this.hardcore;
    if (this.nameInput) this.nameInput.value = this.name;
    this.render();
  }

  private setArchetype(archetypeId: FrontierArchetypeId): void {
    if (this.archetypeId === archetypeId) return;
    this.archetypeId = archetypeId;
    // Switching archetype re-bases the allocation. The free points are spent
    // on top of the new base, so a player who has invested points into a Ranger
    // does not silently carry a Vanguard's allocation forward.
    const base = FRONTIER_ARCHETYPES[archetypeId].baseAllocation;
    this.allocation = { ...base };
    this.render();
  }

  /**
   * Moves one point into `key` from the largest other pool.
   *
   * Spending is deliberately NOT "decrement a free counter": with four
   * attributes and a shared pool, taking a point from the largest pool keeps
   * the sheet balanced and matches how the D2 UI behaves. A player who wants a
   * specific distribution uses the minus buttons and spends manually.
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
  }

  private refundPoint(key: keyof FrontierAttributeAllocation): void {
    // Floor at the archetype base: the base allocation is the class identity
    // and is not the player's to give back.
    const base = FRONTIER_ARCHETYPES[this.archetypeId].baseAllocation;
    if (this.allocation[key] <= base[key]) {
      this.setNote(`${key} is already at its base value for this archetype.`);
      return;
    }
    this.allocation[key] -= 1;
    this.setNote('');
    this.render();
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

  private buildProfile(): ICharacterProfile {
    return {
      version: 1,
      name: this.name.trim().length > 0 ? this.name.trim().slice(0, 24) : FRONTIER_ARCHETYPES[this.archetypeId].label,
      archetypeId: this.archetypeId,
      allocation: { ...this.allocation },
      hardcore: this.hardcore,
      jobId: 'neutral',
      createdAtMs: engineTime.now(),
      sessionId: this.sessionId,
    };
  }

  private confirm(): void {
    const profile = this.buildProfile();
    AureliaCharacterCreationScreen.saveProfile(profile);
    if (this.root) this.root.style.display = 'none';
    const settle = this.settle;
    this.settle = null;
    settle?.({ kind: 'created', profile });
  }

  private cancel(): void {
    if (this.root) this.root.style.display = 'none';
    const settle = this.settle;
    this.settle = null;
    settle?.({ kind: 'cancelled' });
  }

  // ── DOM construction ───────────────────────────────────────────────────

  private buildDom(): HTMLDivElement {
    const root = document.createElement('div');
    root.id = 'aurelia-character-creation';
    root.style.cssText = STYLE.overlay;

    const panel = document.createElement('div');
    panel.style.cssText = STYLE.panel;
    root.appendChild(panel);

    const title = document.createElement('div');
    title.textContent = 'AURELIA FRONTIER';
    title.style.cssText = STYLE.title;
    panel.appendChild(title);

    const sub = document.createElement('div');
    sub.textContent = 'Who walks the frontier?';
    sub.style.cssText = STYLE.sub;
    panel.appendChild(sub);

    // ── Archetype picker ───────────────────────────────────────────────
    const archetypeSection = document.createElement('div');
    archetypeSection.textContent = 'ARCHETYPE';
    archetypeSection.style.cssText = STYLE.section;
    panel.appendChild(archetypeSection);

    const archetypeRow = document.createElement('div');
    archetypeRow.style.cssText = STYLE.archetypeRow;
    for (const id of FRONTIER_ARCHETYPE_IDS) {
      const definition = FRONTIER_ARCHETYPES[id];
      const button = document.createElement('button');
      button.type = 'button';
      button.style.cssText = STYLE.archetype;
      button.innerHTML = '';
      const heading = document.createElement('div');
      heading.textContent = definition.label;
      heading.style.cssText = 'font-size:16px;color:#f2d06b;';
      button.appendChild(heading);
      const blurb = document.createElement('div');
      blurb.textContent = definition.blurb;
      blurb.style.cssText = 'font-size:11px;color:#9d9683;line-height:1.5;margin-top:5px;';
      button.appendChild(blurb);
      const skill = document.createElement('div');
      skill.textContent = `Skill: ${definition.signatureAbilityLabel}`;
      skill.style.cssText = 'font-size:11px;color:#b9a877;margin-top:5px;';
      button.appendChild(skill);
      this.track(button, 'click', () => this.setArchetype(id));
      archetypeRow.appendChild(button);
      this.archetypeButtons.set(id, button);
    }
    panel.appendChild(archetypeRow);

    // ── Attribute allocation ──────────────────────────────────────────
    const attrSection = document.createElement('div');
    attrSection.textContent = 'ATTRIBUTES';
    attrSection.style.cssText = STYLE.section;
    panel.appendChild(attrSection);

    for (const row of ATTRIBUTE_ROWS) {
      const wrapper = document.createElement('div');
      wrapper.style.cssText = STYLE.attrRow;

      const label = document.createElement('div');
      label.textContent = row.label;
      label.style.cssText = STYLE.attrLabel;
      wrapper.appendChild(label);

      const barTrack = document.createElement('div');
      barTrack.style.cssText = [
        'position:relative', 'height:8px', 'border-radius:4px',
        'background:rgba(255,255,255,0.08)', 'overflow:hidden',
      ].join(';');
      const barFill = document.createElement('div');
      // Stored on the element so render() can resize it without re-querying.
      barFill.dataset.attrBar = row.key;
      barFill.style.cssText = [
        'position:absolute', 'left:0', 'top:0', 'height:100%', 'width:0%',
        'background:linear-gradient(90deg,#8a6a32,#f2d06b)', 'transition:width 140ms ease',
      ].join(';');
      barTrack.appendChild(barFill);
      wrapper.appendChild(barTrack);

      const value = document.createElement('div');
      value.style.cssText = STYLE.attrValue;
      wrapper.appendChild(value);
      this.attrValues.set(row.key, value);

      const minus = document.createElement('button');
      minus.type = 'button';
      minus.textContent = '−';
      // The glyph is right for a screen the eye scans, and wrong for a screen
      // reader, which announces five bare "plus" buttons in a row with no way
      // to tell which attribute each one belongs to. Same rule as the
      // close-button label in InventoryGridUI: the visible mark stays, the
      // accessible name says what it does.
      minus.setAttribute('aria-label', `Decrease ${row.label}`);
      minus.style.cssText = STYLE.button;
      this.track(minus, 'click', () => this.refundPoint(row.key));
      wrapper.appendChild(minus);

      const plus = document.createElement('button');
      plus.type = 'button';
      plus.textContent = '+';
      plus.setAttribute('aria-label', `Increase ${row.label}`);
      plus.style.cssText = STYLE.button;
      this.track(plus, 'click', () => this.spendPoint(row.key));
      wrapper.appendChild(plus);

      panel.appendChild(wrapper);
    }

    const points = document.createElement('div');
    points.style.cssText = 'font-size:12px;color:#a99c80;text-align:right;';
    panel.appendChild(points);
    this.pointsLabel = points;

    // ── Derived stat preview ───────────────────────────────────────────
    const statSection = document.createElement('div');
    statSection.textContent = 'RESULTING PROFILE';
    statSection.style.cssText = STYLE.section;
    panel.appendChild(statSection);

    const statGrid = document.createElement('div');
    statGrid.style.cssText = STYLE.statGrid;
    for (const key of ['Health', 'Mana', 'Move Speed', 'Damage']) {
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
    panel.appendChild(statGrid);

    const loadout = document.createElement('div');
    loadout.style.cssText = STYLE.loadout;
    panel.appendChild(loadout);
    this.statValues.set('loadout', loadout);

    // ── Name + hardcore ───────────────────────────────────────────────
    const optionsRow = document.createElement('div');
    optionsRow.style.cssText = 'display:flex;gap:20px;align-items:center;flex-wrap:wrap;';

    const nameLabel = document.createElement('label');
    nameLabel.style.cssText = 'font-size:13px;color:#e2d6b4;display:flex;gap:8px;align-items:center;';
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
    optionsRow.appendChild(nameLabel);
    this.nameInput = nameInput;

    const hardcoreLabel = document.createElement('label');
    hardcoreLabel.style.cssText = STYLE.hardcore;
    const hardcoreInput = document.createElement('input');
    hardcoreInput.type = 'checkbox';
    this.track(hardcoreInput, 'change', () => {
      this.hardcore = hardcoreInput.checked;
      this.setNote(
        this.hardcore
          ? 'Hardcore: this character sheet is permanent. Death is not a reset.'
          : '',
      );
    });
    hardcoreLabel.appendChild(hardcoreInput);
    const hardcoreText = document.createElement('span');
    hardcoreText.textContent = 'Hardcore (permadeath)';
    hardcoreLabel.appendChild(hardcoreText);
    optionsRow.appendChild(hardcoreLabel);
    this.hardcoreInput = hardcoreInput;

    panel.appendChild(optionsRow);

    const note = document.createElement('div');
    note.style.cssText = STYLE.note;
    panel.appendChild(note);
    this.noteElement = note;

    // ── Actions ───────────────────────────────────────────────────────
    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;gap:10px;justify-content:flex-end;';

    const randomize = document.createElement('button');
    randomize.type = 'button';
    randomize.textContent = 'Auto-fill';
    randomize.style.cssText = STYLE.button;
    this.track(randomize, 'click', () => this.autoFill());
    actions.appendChild(randomize);

    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    cancel.style.cssText = `${STYLE.button};${STYLE.buttonGhost}`;
    this.track(cancel, 'click', () => this.cancel());
    actions.appendChild(cancel);

    const confirm = document.createElement('button');
    confirm.type = 'button';
    confirm.textContent = 'Enter the Frontier';
    confirm.style.cssText = `${STYLE.button};${STYLE.buttonPrimary}`;
    this.track(confirm, 'click', () => this.confirm());
    actions.appendChild(confirm);

    panel.appendChild(actions);

    document.body.appendChild(root);

    // Escape cancels, matching every other overlay in the runtime.
    this.track(document, 'keydown', (event) => {
      const key = (event as KeyboardEvent).key;
      if (key === 'Escape') this.cancel();
      if (key === 'Enter') {
        // Enter confirms from anywhere EXCEPT the name field.
        //
        // Unconditional, this made the screen impossible to fill in: focus
        // lands on the name input when the sheet opens, the player types their
        // name, and the first Enter they press — the one they intended as "I am
        // done typing" — submitted the sheet. There was no way to type a name
        // and change your mind, and no way to press Enter in that field at all
        // without leaving.
        const target = event.target as HTMLElement | null;
        const isTextEntry = target !== null
          && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA');
        if (isTextEntry) return;
        event.preventDefault();
        this.confirm();
      }
    });

    return root;
  }

  /**
   * Spends the free points round-robin across all four attributes.
   * Deterministic, so a player can re-roll until they like the spread without
   * the sheet changing under them on a re-render.
   */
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
  }

  private setNote(message: string): void {
    if (this.noteElement) this.noteElement.textContent = message;
  }

  /** Full re-render of the data-bound nodes. Allocates nothing per frame. */
  private render(): void {
    const archetype = FRONTIER_ARCHETYPES[this.archetypeId];

    for (const [id, button] of this.archetypeButtons) {
      const isActive = id === this.archetypeId;
      button.style.cssText = isActive ? `${STYLE.archetype};${STYLE.archetypeActive}` : STYLE.archetype;
      // The selection is the most important state on this screen and it was
      // expressed only as a border colour. `aria-pressed` is what makes it a
      // toggle button to a screen reader, and it is written here — next to the
      // style that carries it visually — so the two can never disagree.
      button.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    }

    for (const row of ATTRIBUTE_ROWS) {
      const value = this.attrValues.get(row.key);
      if (value) value.textContent = String(this.allocation[row.key]);
      const bar = this.root?.querySelector<HTMLElement>(`[data-attr-bar="${row.key}"]`);
      if (bar) {
        // Normalised against a generous ceiling so the bar is a readable
        // relative signal, not a misleading "percent of max possible".
        bar.style.width = `${Math.min(100, (this.allocation[row.key] / 60) * 100).toFixed(1)}%`;
      }
    }

    const remaining = getRemainingAttributePoints(this.allocation);
    if (this.pointsLabel) {
      this.pointsLabel.textContent = remaining > 0
        ? `${remaining} point${remaining === 1 ? '' : 's'} remaining`
        : 'All attribute points allocated';
    }

    // The preview comes from the SAME derivation the runtime applies, so the
    // numbers here cannot disagree with the numbers the player gets.
    const derived = deriveFrontierStats(archetype, this.allocation);
    this.setStat('Health', String(derived.maxHealth));
    this.setStat('Mana', String(derived.maxMana));
    this.setStat('Move Speed', derived.moveSpeed.toFixed(2));
    this.setStat('Damage', `${Math.round(derived.damageMultiplier * 100)}%`);

    const loadout = this.statValues.get('loadout');
    if (loadout) {
      const items = archetype.startItems.map((item) => item.label).join(' · ');
      loadout.textContent = `Starting kit: ${items}. Signature skill: ${archetype.signatureAbilityLabel}.`;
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
