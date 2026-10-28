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
 * header warns against. This class provides a separate selection list and create/edit form,
 * while reusing the shared allocator and its persistence rules.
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
import { AureliaAttributeAllocator, loadFrontierCharacterProfile, saveFrontierCharacterProfile, clearFrontierCharacterProfile } from './AureliaAttributeAllocator';
import type { MenuIdentitySystem } from './MenuIdentitySystem';
import { AVATAR_MODEL_VARIANTS, AVATAR_TEXTURE_STYLES, type AvatarModelVariant, type AvatarTextureStyle } from '../../2-systems/gameplay/game/AvatarBuilder';

const STYLE = {
  root: 'display:flex;flex-direction:column;gap:12px;height:100%;',
  intro: 'font-size:12px;line-height:1.6;color:#9c8f74;',
  roster: 'display:flex;flex-direction:column;gap:8px;align-items:stretch;',
  rosterChip: [
    'padding:10px 12px', 'background:rgba(255,255,255,0.03)', 'color:#c9b98f',
    'border:1px solid #4a3a20', 'border-radius:4px', 'cursor:pointer',
    'font-family:Georgia,serif', 'font-size:13px', 'letter-spacing:0.5px', 'text-align:left',
  ].join(';'),
  rosterChipActive: [
    'padding:10px 12px', 'background:#7a5a25', 'color:#fff3d0',
    'border:1px solid #f2d06b', 'border-radius:4px', 'cursor:pointer',
    'font-family:Georgia,serif', 'font-size:13px', 'letter-spacing:0.5px', 'text-align:left',
  ].join(';'),
  selectionStatus: 'font-size:12px;line-height:1.5;color:#9c8f74;',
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
  /** Called after an explicit create/save action, not when joining with the current sheet. */
  readonly onSave: () => void;
  /** Keeps the menu's ENTER / EDIT actions in sync with an explicit roster selection. */
  readonly onSelectionChange: () => void;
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
  /**
   * Re-fetch the server roster and redraw it. Called after a successful delete so the
   * list reconciles with the server automatically instead of asking the player to
   * refresh by hand.
   */
  readonly refreshRoster?: () => Promise<void>;
}

export class CharacterSheetPanel {
  private readonly root: HTMLDivElement;
  private readonly rosterHost: HTMLDivElement;
  private readonly selectionStatus: HTMLDivElement;
  private readonly sheetHost: HTMLDivElement;
  private readonly previewHost: HTMLDivElement;
  private readonly summaryName: HTMLDivElement;
  private readonly summaryClass: HTMLDivElement;
  private readonly intro: HTMLDivElement;
  private readonly summary: HTMLDivElement;
  private readonly actions: HTMLDivElement;
  private readonly confirm: HTMLButtonElement;
  private readonly allocator: AureliaAttributeAllocator;
  private readonly menuIdentity: MenuIdentitySystem | null;
  /** The server roster, most recently updated first. Empty when offline or never fetched. */
  private roster: ServerCharacterEntry[] = [];
  private mode: 'selection' | 'editor' = 'selection';
  private editorSnapshot: {
    profile: ICharacterProfile | null;
    selectedId: string | null;
    locked: boolean;
  } | null = null;

  constructor(private readonly options: CharacterSheetPanelOptions) {
    this.menuIdentity = options.menuIdentity ?? null;
    this.root = document.createElement('div');
    this.root.style.cssText = STYLE.root;

    this.intro = document.createElement('div');
    this.intro.style.cssText = STYLE.intro;
    this.root.appendChild(this.intro);

    // Character selection is a separate state from the editor. The player chooses a sheet
    // here, then uses the clearly-labelled menu action to enter the hub.
    this.rosterHost = document.createElement('div');
    this.rosterHost.style.cssText = STYLE.roster;
    this.root.appendChild(this.rosterHost);
    this.selectionStatus = document.createElement('div');
    this.selectionStatus.style.cssText = STYLE.selectionStatus;
    this.root.appendChild(this.selectionStatus);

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

    this.summary = document.createElement('div');
    this.summary.style.cssText = STYLE.summary;
    this.summaryName = document.createElement('div');
    this.summaryName.style.cssText = STYLE.summaryLine;
    this.summaryClass = document.createElement('div');
    this.summaryClass.style.cssText = STYLE.summaryLine;
    this.summary.appendChild(this.summaryName);
    this.summary.appendChild(this.summaryClass);
    this.root.appendChild(this.summary);

    this.actions = document.createElement('div');
    this.actions.style.cssText = STYLE.actions;

    const reroll = document.createElement('button');
    reroll.type = 'button';
    reroll.textContent = 'RANDOMISE NAME';
    reroll.style.cssText = STYLE.ghost;
    reroll.addEventListener('click', () => this.rerollName());
    this.actions.appendChild(reroll);

    this.confirm = document.createElement('button');
    this.confirm.type = 'button';
    this.confirm.style.cssText = STYLE.confirm;
    this.confirm.addEventListener('click', () => this.saveCharacter());
    this.actions.appendChild(this.confirm);

    this.root.appendChild(this.actions);

    // Constructed LAST, and only now that the host element exists. The allocator mounts
    // itself into `getElement()` during its constructor, so building it earlier would
    // append the sheet ahead of the intro instead of inside the scroll region.
    this.allocator = new AureliaAttributeAllocator(SHEET_SESSION_ID, (profile) => {
      this.refreshSummary(profile);
      this.menuIdentity?.setGender(profile.gender);
    });
    const element = this.allocator.getElement();
    if (element !== null) this.sheetHost.appendChild(element);

    // Scale controls — let the player size their character. Writes through to the
    // identity preview so the change is visible immediately.
    if (this.menuIdentity) {
      const scaleHost = document.createElement('div');
      scaleHost.style.cssText = 'display:flex;flex-direction:column;gap:6px;padding-top:6px;border-top:1px solid #4a3a20;';
      const makeSlider = (label: string, key: 'scaleX' | 'scaleY' | 'chestSize' | 'shoulderWidth' | 'armLength', min: number, max: number) => {
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;align-items:center;gap:8px;';
        const lbl = document.createElement('span');
        lbl.textContent = label;
        lbl.style.cssText = 'font-size:11px;color:#9c8f74;min-width:52px;';
        const input = document.createElement('input');
        input.type = 'range';
        input.min = String(min);
        input.max = String(max);
        input.step = '0.01';
        const initial = this.menuIdentity!.getAppearance()[key];
        input.value = String(initial);
        input.style.cssText = 'flex:1;';
        const val = document.createElement('span');
        val.textContent = Number(initial).toFixed(2);
        val.style.cssText = 'font-size:11px;color:#c9b98f;min-width:36px;text-align:right;';
        input.addEventListener('input', () => {
          const v = Number(input.value);
          val.textContent = v.toFixed(2);
          this.menuIdentity!.applyAppearancePatch({ [key]: v });
        });
        row.appendChild(lbl);
        row.appendChild(input);
        row.appendChild(val);
        scaleHost.appendChild(row);
      };
      makeSlider('Width', 'scaleX', 0.7, 1.6);
      makeSlider('Height', 'scaleY', 0.7, 1.6);
      makeSlider('Chest', 'chestSize', 0.5, 2.0);
      makeSlider('Shoulders', 'shoulderWidth', 0.5, 2.0);
      makeSlider('Arm length', 'armLength', 0.5, 2.0);
      this.sheetHost.appendChild(scaleHost);

      // Model + texture + color controls — match the customize screen so the
      // hub creator can change the avatar's model and texture, not just size.
      const appearanceHost = document.createElement('div');
      appearanceHost.style.cssText = 'display:flex;flex-direction:column;gap:6px;padding-top:6px;border-top:1px solid #4a3a20;';

      const makeSelect = (label: string, options: readonly string[], initial: string, onChange: (value: string) => void) => {
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;align-items:center;gap:8px;';
        const lbl = document.createElement('span');
        lbl.textContent = label;
        lbl.style.cssText = 'font-size:11px;color:#9c8f74;min-width:52px;';
        const select = document.createElement('select');
        select.style.cssText = 'flex:1;padding:4px 6px;background:rgba(0,0,0,0.35);border:1px solid #4a3a20;color:#e8dcc2;font-family:Georgia,serif;font-size:12px;';
        for (const optionValue of options) {
          const option = document.createElement('option');
          option.value = optionValue;
          option.textContent = optionValue;
          select.appendChild(option);
        }
        select.value = initial;
        select.addEventListener('change', () => onChange(select.value));
        row.appendChild(lbl);
        row.appendChild(select);
        appearanceHost.appendChild(row);
      };

      const appearance = this.menuIdentity!.getAppearance();
      makeSelect('Model', AVATAR_MODEL_VARIANTS, appearance.modelVariant, (value) => {
        this.menuIdentity!.applyAppearancePatch({ modelVariant: value as AvatarModelVariant });
      });
      makeSelect('Texture', AVATAR_TEXTURE_STYLES, appearance.textureStyle, (value) => {
        this.menuIdentity!.applyAppearancePatch({ textureStyle: value as AvatarTextureStyle });
      });

      const colorRow = (label: string, key: 'bodyColor' | 'accentColor' | 'skinColor' | 'legColor' | 'boneColor') => {
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;align-items:center;gap:8px;';
        const lbl = document.createElement('span');
        lbl.textContent = label;
        lbl.style.cssText = 'font-size:11px;color:#9c8f74;min-width:52px;';
        const input = document.createElement('input');
        input.type = 'color';
        input.value = `#${appearance[key].toString(16).padStart(6, '0')}`;
        input.style.cssText = 'width:44px;height:24px;padding:0;border:none;background:none;cursor:pointer;';
        input.addEventListener('input', () => {
          this.menuIdentity!.applyAppearancePatch({ [key]: Number.parseInt(String(input.value).replace('#', ''), 16) });
        });
        row.appendChild(lbl);
        row.appendChild(input);
        appearanceHost.appendChild(row);
      };
      colorRow('Body', 'bodyColor');
      colorRow('Accent', 'accentColor');
      colorRow('Skin', 'skinColor');
      colorRow('Legs', 'legColor');
      colorRow('Bones', 'boneColor');

      this.sheetHost.appendChild(appearanceHost);
    }

    this.refreshSummary(this.allocator.getProfile());
    this.showSelection();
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
    this.options.onSelectionChange();
  }

  /**
   * Start a fresh sheet: clear the selection so the next POST creates, and reset the
   * allocator to its default. The default is NOT saved — an unsaved "+ NEW" that the
   * player abandons must not overwrite their browser copy with a ranger.
   */
  beginEditor(creating: boolean): void {
    this.editorSnapshot = {
      profile: loadFrontierCharacterProfile(),
      selectedId: loadSelectedCharacterId(),
      locked: this.allocator.isLocked(),
    };
    if (creating) {
      saveSelectedCharacterId(null);
      this.allocator.setLocked(false);
      this.allocator.resetToDefaults();
    }
    this.refreshSummary(this.allocator.getProfile());
    this.renderRoster();
    this.showEditor(creating);
  }

  cancelEditor(): void {
    const snapshot = this.editorSnapshot;
    if (!snapshot) return;
    if (snapshot.profile) {
      this.allocator.setProfile(snapshot.profile);
    } else {
      this.allocator.resetToDefaults();
    }
    saveSelectedCharacterId(snapshot.selectedId);
    this.allocator.setLocked(snapshot.locked);
    this.editorSnapshot = null;
    this.refreshSummary(this.allocator.getProfile());
    this.renderRoster();
  }

  showSelection(): void {
    this.mode = 'selection';
    this.intro.textContent = 'Choose a character to continue, or create a new one.';
    this.rosterHost.style.display = '';
    this.selectionStatus.style.display = '';
    this.sheetHost.style.display = 'none';
    this.summary.style.display = 'none';
    this.actions.style.display = 'none';
    this.renderRoster();
  }

  showEditor(creating: boolean): void {
    this.mode = 'editor';
    this.intro.textContent = creating
      ? 'Create your character. This saves it on this device and returns you to character selection.'
      : 'Edit your selected character. Save changes to return to character selection.';
    this.rosterHost.style.display = 'none';
    this.selectionStatus.style.display = 'none';
    this.sheetHost.style.display = '';
    this.summary.style.display = '';
    this.actions.style.display = '';
    this.confirm.textContent = creating ? 'CREATE CHARACTER' : 'SAVE CHANGES';
  }

  isEditing(): boolean {
    return this.mode === 'editor';
  }

  isLocked(): boolean {
    return this.allocator.isLocked();
  }

  private renderRoster(): void {
    const host = this.rosterHost;
    host.innerHTML = '';
    const selectedId = loadSelectedCharacterId();
    let hasSelectedServerEntry = false;
    for (const entry of this.roster) {
      const classLabel = FRONTIER_ARCHETYPES[entry.profile.archetypeId]?.label ?? entry.profile.archetypeId;
      const chip = this.createRosterButton(
        `${entry.profile.name} · ${classLabel}${entry.locked ? '  ·  PLAYED' : ''}`,
        entry.characterId === selectedId,
        entry.locked ? 'Played characters are read-only.' : 'Select this character.',
      );
      if (entry.characterId === selectedId) hasSelectedServerEntry = true;
      chip.addEventListener('click', () => this.selectRosterEntry(entry.characterId));
      host.appendChild(chip);
      if (this.options.deleteServerCharacter) {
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

    const localProfile = loadFrontierCharacterProfile();
    if (localProfile && !hasSelectedServerEntry) {
      const classLabel = FRONTIER_ARCHETYPES[localProfile.archetypeId]?.label ?? localProfile.archetypeId;
      const local = this.createRosterButton(
        `${localProfile.name} · ${classLabel}  ·  THIS DEVICE`,
        selectedId === null,
        'Use the character saved in this browser.',
      );
      host.appendChild(local);

      const del = document.createElement('button');
      del.type = 'button';
      del.textContent = '×';
      del.title = `Delete ${localProfile.name} from this browser`;
      del.style.cssText = STYLE.rosterDelete;
      del.addEventListener('click', (event) => {
        event.stopPropagation();
        void this.deleteLocalCharacter();
      });
      host.appendChild(del);
    }

    const hasCharacter = this.hasLocalSave() || this.roster.some((entry) => entry.characterId === selectedId);
    this.selectionStatus.textContent = hasCharacter
      ? 'Selected character is ready. Choose the highlighted menu action to continue.'
      : 'No character yet. Choose CREATE CHARACTER to make one before entering the hub.';
    if (!hasCharacter) this.clearPreview();
  }

  private createRosterButton(label: string, selected: boolean, title: string): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.title = title;
    button.style.cssText = selected ? STYLE.rosterChipActive : STYLE.rosterChip;
    return button;
  }

  private async deleteRosterEntry(characterId: string): Promise<void> {
    const deleter = this.options.deleteServerCharacter;
    if (!deleter) return;
    try {
      if (!(await deleter(characterId))) {
        this.selectionStatus.textContent = 'Character could not be deleted. It may have already been removed; refresh the character list and try again.';
        return;
      }
    } catch (error) {
      console.error('[CharacterSheetPanel] Failed to delete character.', error);
      this.selectionStatus.textContent = 'Character could not be deleted because the server request failed.';
      return;
    }
    this.roster = this.roster.filter((entry) => entry.characterId !== characterId);
    if (loadSelectedCharacterId() === characterId) {
      saveSelectedCharacterId(null);
    }
    this.renderRoster();
    // Reconcile with the server automatically: the roster reflects committed state,
    // so re-fetch after a deletion rather than leaving a stale list (and rather than
    // telling the player to refresh with no refresh button to hand).
    void this.options.refreshRoster?.();
  }

  /**
   * Clear the locally-saved draft character (the "THIS DEVICE" chip) from
   * localStorage and drop the saved selection, so a completely clean character
   * list is possible.
   */
  private deleteLocalCharacter(): void {
    clearFrontierCharacterProfile();
    saveSelectedCharacterId(null);
    this.renderRoster();
    this.options.onSelectionChange();
  }

  /** Clear the 3D preview avatar so the viewport is empty when there is no character. */
  private clearPreview(): void {
    this.menuIdentity?.clearPreview();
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
    this.editorSnapshot = null;
    this.refreshSummary(profile);
    this.options.onCommit(profile);
    return profile;
  }

  private saveCharacter(): void {
    this.commit();
    this.options.onSave();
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