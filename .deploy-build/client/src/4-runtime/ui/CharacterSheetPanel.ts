/**
 * CharacterSheetPanel — the menu-level character sheet.
 *
 * WHY A PANEL AND NOT `AureliaCharacterSelect`
 * --------------------------------------------
 * The engine already has a full-screen character gate: `AureliaCharacterSelect`, opened by
 * `GameLaunchCoordinator` through the `openCharacterSelect` seam on the frontier launch
 * path. It is a good screen and it is the right gate for "I picked Aurelia Frontier from
 * the play menu". It is the wrong shape for this one, for one reason: it is a MODAL that
 * owns the whole viewport, and this panel is one screen of a menu that is still navigable
 * — the player must be able to see what they are about to host with, go back, and change
 * their mind.
 *
 * So the sheet CONTENT is reused rather than reimplemented. `AureliaAttributeAllocator`
 * already owns name, class, gender, the fifteen points, hardcore, the derived-stat preview,
 * persistence and validation. A second sheet would mean two writers of one storage key and
 * two cancel paths, which is exactly the duplication `AureliaAttributeAllocator`'s own
 * header warns against. This class is a mount point and two buttons, and deliberately
 * nothing else.
 *
 * WHY THE BACKDROP IS THE CHARACTER, NOT THE MONOLITH
 * ---------------------------------------------------
 * A character screen is the one menu screen whose subject is the player. The held menu
 * camera already frames the local avatar, so the sheet is shown against the player's own
 * body rather than against the vista, and the choice being made can be seen rather than
 * only read.
 */

import {
  FRONTIER_ARCHETYPES,
  loadSelectedCharacterId,
  saveSelectedCharacterId,
  type ICharacterProfile,
  type ServerCharacterEntry,
} from '../../2-systems/gameplay/systems/frontier/FrontierContracts';
import { AureliaAttributeAllocator, loadFrontierCharacterProfile, saveFrontierCharacterProfile } from './AureliaAttributeAllocator';
import type { MenuIdentitySystem } from './MenuIdentitySystem';

const STYLE = {
  root: 'display:flex;flex-direction:column;gap:12px;height:100%;',
  intro: 'font-size:12px;line-height:1.6;color:#9c8f74;',
  roster: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap;',
  rosterChip: [
    'padding:6px 10px', 'background:transparent', 'color:#c9b98f',
    'border:1px solid #4a3a20', 'border-radius:4px', 'cursor:pointer',
    'font-family:Georgia,serif', 'font-size:11px', 'letter-spacing:1px',
  ].join(';'),
  rosterChipActive: [
    'padding:6px 10px', 'background:#7a5a25', 'color:#fff3d0',
    'border:1px solid #f2d06b', 'border-radius:4px', 'cursor:pointer',
    'font-family:Georgia,serif', 'font-size:11px', 'letter-spacing:1px',
  ].join(';'),
  rosterDelete: [
    'padding:2px 6px', 'background:transparent', 'color:#8a5a4a',
    'border:1px solid #4a2a20', 'border-radius:4px', 'cursor:pointer',
    'font-family:Georgia,serif', 'font-size:10px',
  ].join(';'),
  sheet: 'display:flex;flex-direction:column;gap:10px;flex:1;min-height:0;overflow-y:auto;padding-right:6px;',
  summary: 'display:flex;flex-direction:column;gap:4px;margin-top:auto;padding-top:10px;border-top:1px solid #4a3a20;',
  summaryLine: 'font-size:11px;letter-spacing:1px;color:#c9b98f;',
  actions: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;',
  confirm: [
    'padding:9px 16px', 'background:#7a5a25', 'color:#fff3d0',
    'border:1px solid #f2d06b', 'border-radius:4px', 'cursor:pointer',
    'font-family:Georgia,serif', 'font-size:13px', 'letter-spacing:1px',
  ].join(';'),
  ghost: [
    'padding:9px 16px', 'background:transparent', 'color:#a99c80',
    'border:1px solid #4a3a20', 'border-radius:4px', 'cursor:pointer',
    'font-family:Georgia,serif', 'font-size:13px',
  ].join(';'),
} as const;

/** Diagnostics only, matching the id the frontier gate records for its own sheet. */
const SHEET_SESSION_ID = 'main_menu_character_sheet';

export interface CharacterSheetPanelOptions {
  /**
   * Called after the sheet has been persisted. The caller owns what happens next — host,
   * go back, nothing — so the panel does not need to know about lobbies.
   *
   * ALWAYS FIRES AFTER `commit()`, never before. The server reads the sheet from storage
   * at join time, so a character committed after the host attempt would arrive too late to
   * affect anything: the socket payload would carry the previous character.
   */
  readonly onCommit: (profile: ICharacterProfile) => void;
  /**
   * A fresh name. Supplied by the caller so the RNG stays the engine's — this panel has
   * no business reaching for a random source of its own.
   */
  readonly suggestName: () => string;
  /**
   * The menu's identity system, when the bootstrap has one. Supplies the live 3D avatar
   * preview canvas. Optional so the sheet keeps working where no identity system exists
   * (tests, editor-only builds) — the preview host then shows a placeholder.
   */
  readonly menuIdentity?: MenuIdentitySystem | null;
  /**
   * Delete a server character by id. Resolves true when the server confirms. Optional —
   * without it the roster shows no delete buttons and selection/creation still work.
   */
  readonly deleteServerCharacter?: (characterId: string) => Promise<boolean>;
}

export class CharacterSheetPanel {
  private readonly root: HTMLDivElement;
  private readonly rosterHost: HTMLDivElement;
  private readonly sheetHost: HTMLDivElement;
  private readonly previewHost: HTMLDivElement;
  private readonly summaryName: HTMLDivElement;
  private readonly summaryClass: HTMLDivElement;
  private readonly allocator: AureliaAttributeAllocator;
  private readonly menuIdentity: MenuIdentitySystem | null;
  /** The server roster, most recently updated first. Empty when offline or never fetched. */
  private roster: ServerCharacterEntry[] = [];

  constructor(private readonly options: CharacterSheetPanelOptions) {
    this.menuIdentity = options.menuIdentity ?? null;
    this.root = document.createElement('div');
    this.root.style.cssText = STYLE.root;

    const intro = document.createElement('div');
    intro.style.cssText = STYLE.intro;
    intro.textContent =
      'The character you bring to a hosted frontier. Saved to this browser, and sent with you '
      + 'when you host or join.';
    this.root.appendChild(intro);

    // The roster: every server-held character as a chip, plus "+ NEW". Hidden until the
    // first fetch lands — a bar with one disabled chip is worse than no bar.
    this.rosterHost = document.createElement('div');
    this.rosterHost.style.cssText = `${STYLE.roster};display:none;`;
    this.root.appendChild(this.rosterHost);

    // The live 3D avatar preview. The identity system owns the canvas (and its WebGL
    // renderer), so it is borrowed rather than rebuilt — one renderer, one preview.
    this.previewHost = document.createElement('div');
    this.previewHost.style.cssText = [
      'width:100%', 'aspect-ratio:1/1', 'max-height:38vh', 'min-height:220px',
      'background:linear-gradient(180deg,#151109,#0a0806)',
      'border:1px solid #4a3a20', 'display:flex',
      'align-items:center', 'justify-content:center',
      'color:#6f6a5c', 'font-size:12px', 'overflow:hidden',
    ].join(';');
    this.root.appendChild(this.previewHost);
    this.mountPreview();

    this.sheetHost = document.createElement('div');
    this.sheetHost.style.cssText = STYLE.sheet;
    this.root.appendChild(this.sheetHost);

    const summary = document.createElement('div');
    summary.style.cssText = STYLE.summary;
    this.summaryName = document.createElement('div');
    this.summaryName.style.cssText = STYLE.summaryLine;
    this.summaryClass = document.createElement('div');
    this.summaryClass.style.cssText = STYLE.summaryLine;
    summary.appendChild(this.summaryName);
    summary.appendChild(this.summaryClass);
    this.root.appendChild(summary);

    const actions = document.createElement('div');
    actions.style.cssText = STYLE.actions;

    const reroll = document.createElement('button');
    reroll.type = 'button';
    reroll.textContent = 'RANDOMISE NAME';
    reroll.style.cssText = STYLE.ghost;
    reroll.addEventListener('click', () => this.rerollName());
    actions.appendChild(reroll);

    const confirm = document.createElement('button');
    confirm.type = 'button';
    confirm.textContent = 'SAVE CHARACTER';
    confirm.style.cssText = STYLE.confirm;
    confirm.addEventListener('click', () => this.commit());
    actions.appendChild(confirm);

    this.root.appendChild(actions);

    // Constructed LAST, and only now that the host element exists. The allocator mounts
    // itself into `getElement()` during its constructor, so building it earlier would
    // append the sheet ahead of the intro instead of inside the scroll region.
    this.allocator = new AureliaAttributeAllocator(SHEET_SESSION_ID, (profile) => {
      this.refreshSummary(profile);
    });
    const element = this.allocator.getElement();
    if (element !== null) this.sheetHost.appendChild(element);
    this.refreshSummary(this.allocator.getProfile());
  }

  getElement(): HTMLElement {
    return this.root;
  }

  /** The sheet as it stands, for a caller that wants to read it without committing. */
  getProfile(): ICharacterProfile {
    return this.allocator.getProfile();
  }

  /**
   * Whether the browser holds a saved sheet.
   *
   * The menu asks this — not the storage module directly — so the "local save exists" rule
   * lives with the panel that owns the sheet. Used to decide whether a server fetch may
   * adopt (fresh browser) or must only fill the roster (work in progress).
   */
  hasLocalSave(): boolean {
    return loadFrontierCharacterProfile() !== null;
  }

  /**
   * Adopt a server-held sheet into the allocator, so the screen shows the character the
   * player actually has rather than a stale browser copy.
   *
   * Called by the menu after `GET /auth/characters` answers. No-ops on a null sheet
   * (server knows no character for this identity — the local sheet stands).
   */
  adoptServerProfile(profile: ICharacterProfile | null): void {
    if (!profile) return;
    this.allocator.setProfile(profile);
    this.refreshSummary(this.allocator.getProfile());
  }

  /**
   * Replace the roster with freshly fetched server characters and redraw the chips.
   *
   * The working sheet is NOT touched: the roster is a list to pick from, not a value to
   * adopt. Selection is explicit (`selectRosterEntry`), background adoption is how edits
   * got clobbered.
   */
  setRoster(entries: ServerCharacterEntry[]): void {
    this.roster = [...entries];
    this.renderRoster();
  }

  /**
   * Select a roster entry: its sheet becomes the working sheet, its id becomes the saved
   * selection, and the sheet is persisted locally immediately.
   *
   * The immediate local save is what makes selection survive a menu round-trip and a
   * hot-reload: the join path reads the browser copy, so a selection that lived only in
   * memory would join as the wrong character. Explicit choice, explicit write.
   */
  selectRosterEntry(characterId: string): void {
    const entry = this.roster.find((candidate) => candidate.characterId === characterId);
    if (!entry) return;
    this.allocator.setProfile(entry.profile);
    saveSelectedCharacterId(entry.characterId);
    saveFrontierCharacterProfile(this.allocator.getProfile());
    this.allocator.setLocked(entry.locked);
    this.refreshSummary(this.allocator.getProfile());
    this.renderRoster();
  }

  /**
   * Start a fresh sheet: clear the selection so the next POST creates, and reset the
   * allocator to its default. The default is NOT saved — an unsaved "+ NEW" that the
   * player abandons must not overwrite their browser copy with a ranger.
   */
  startNewCharacter(): void {
    saveSelectedCharacterId(null);
    this.allocator.setLocked(false);
    this.refreshSummary(this.allocator.getProfile());
    this.renderRoster();
  }

  private renderRoster(): void {
    const host = this.rosterHost;
    host.innerHTML = '';
    if (this.roster.length === 0) {
      host.style.display = 'none';
      return;
    }
    host.style.display = '';
    const selectedId = loadSelectedCharacterId();
    for (const entry of this.roster) {
      const chip = document.createElement('button');
      chip.type = 'button';
      const classLabel = FRONTIER_ARCHETYPES[entry.profile.archetypeId]?.label ?? entry.profile.archetypeId;
      chip.textContent = `${entry.profile.name} · ${classLabel}${entry.locked ? ' 🔒' : ''}`;
      chip.title = entry.locked ? 'Played — read-only' : 'Select this character';
      chip.style.cssText = entry.characterId === selectedId ? STYLE.rosterChipActive : STYLE.rosterChip;
      chip.addEventListener('click', () => this.selectRosterEntry(entry.characterId));
      host.appendChild(chip);
      if (!entry.locked && this.options.deleteServerCharacter) {
        const del = document.createElement('button');
        del.type = 'button';
        del.textContent = '×';
        del.title = `Delete ${entry.profile.name}`;
        del.style.cssText = STYLE.rosterDelete;
        del.addEventListener('click', (event) => {
          event.stopPropagation();
          void this.deleteRosterEntry(entry.characterId);
        });
        host.appendChild(del);
      }
    }
    const fresh = document.createElement('button');
    fresh.type = 'button';
    fresh.textContent = '+ NEW';
    fresh.title = 'Start a fresh character';
    fresh.style.cssText = selectedId === null ? STYLE.rosterChipActive : STYLE.rosterChip;
    fresh.addEventListener('click', () => this.startNewCharacter());
    host.appendChild(fresh);
  }

  private async deleteRosterEntry(characterId: string): Promise<void> {
    const deleter = this.options.deleteServerCharacter;
    if (!deleter) return;
    try {
      if (!(await deleter(characterId))) return;
    } catch {
      return;
    }
    this.roster = this.roster.filter((entry) => entry.characterId !== characterId);
    if (loadSelectedCharacterId() === characterId) {
      saveSelectedCharacterId(null);
    }
    this.renderRoster();
  }

  /**
   * Borrow the identity system's preview canvas into this screen.
   * Idempotent: re-opening the screen re-mounts the same canvas.
   */
  mountPreview(): void {
    if (!this.menuIdentity) {
      this.previewHost.textContent = 'No preview available';
      return;
    }
    this.previewHost.textContent = '';
    this.previewHost.style.cssText = 'display:block;';
    this.menuIdentity.mountPreviewInto(this.previewHost);
    const canvas = this.menuIdentity.getViewportElement();
    canvas.style.cssText = [
      'width:100%', 'aspect-ratio:1/1', 'max-height:38vh', 'display:block',
      'border:1px solid #4a3a20', 'background:#0b0b0b',
      'image-rendering:pixelated', 'min-height:220px', 'object-fit:contain',
    ].join(';');
  }

  /**
   * Hand the borrowed canvas back. The menu calls this when leaving the character
   * screen, so the customize screen keeps its preview after a visit here.
   */
  restorePreview(): void {
    this.menuIdentity?.restorePreview();
  }

  /**
   * Persist, then report. The single write path, and the menu's HOST action calls it
   * directly rather than reaching into the allocator — a host attempt that skipped the
   * commit would silently launch the previous character.
   */
  commit(): ICharacterProfile {
    const profile = this.allocator.commit();
    this.refreshSummary(profile);
    this.options.onCommit(profile);
    return profile;
  }

  private rerollName(): void {
    // Routed through the allocator, not written into the input directly: the allocator
    // owns the name, and setting the DOM field alone would be overwritten by its next
    // render — a button that visibly does nothing.
    this.allocator.setName(this.options.suggestName());
  }

  private refreshSummary(profile: ICharacterProfile): void {
    this.summaryName.textContent = `NAME  ${profile.name}`;
    this.summaryClass.textContent = `CLASS  ${FRONTIER_ARCHETYPES[profile.archetypeId].label}`;
  }

  /**
   * No `dispose()`, and that is a decision rather than an oversight.
   *
   * The panel is owned by `MainMenu` for the menu's whole lifetime — built on first visit
   * to the character screen, reused after that, because it holds the name field the player
   * has been typing into. `MainMenu.destroy()` drops the reference and the node with it.
   *
   * A `dispose()` here would be the kind of method that looks responsible and is never
   * called. If the panel ever does need tearing down, the thing that needs tearing down is
   * the `MainMenu` that caches it, and that is where the call has to live.
   */
}