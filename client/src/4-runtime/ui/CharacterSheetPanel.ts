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

import { FRONTIER_ARCHETYPES, type ICharacterProfile } from '../../2-systems/gameplay/systems/frontier/FrontierContracts';
import { AureliaAttributeAllocator } from './AureliaAttributeAllocator';

const STYLE = {
  root: 'display:flex;flex-direction:column;gap:12px;height:100%;',
  intro: 'font-size:12px;line-height:1.6;color:#9c8f74;',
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
}

export class CharacterSheetPanel {
  private readonly root: HTMLDivElement;
  private readonly sheetHost: HTMLDivElement;
  private readonly summaryName: HTMLDivElement;
  private readonly summaryClass: HTMLDivElement;
  private readonly allocator: AureliaAttributeAllocator;

  constructor(private readonly options: CharacterSheetPanelOptions) {
    this.root = document.createElement('div');
    this.root.style.cssText = STYLE.root;

    const intro = document.createElement('div');
    intro.style.cssText = STYLE.intro;
    intro.textContent =
      'The character you bring to a hosted frontier. Saved to this browser, and sent with you '
      + 'when you host or join.';
    this.root.appendChild(intro);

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