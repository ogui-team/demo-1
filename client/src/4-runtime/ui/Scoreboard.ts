import { StateManager } from '@engine/4-runtime/runtime/foundation/state/StateManager';
import { PlayerRuntimeState, RoundState, createDefaultPlayerState, sortPlayersForScoreboard } from '../../2-systems/gameplay/game/PlayerState';
import { OGUI, OGUI_RADIUS, OGUI_SHADOW } from '@engine/2-systems/render/ui/OGUITheme';
import { isActionBindingActive } from '@engine/0-foundation/foundation/KeybindingStore';

interface DriftBombScoreboardState {
  phase: string;
  roundNumber: number;
  phaseTimeRemaining: number;
  attackersRoundsWon: number;
  defendersRoundsWon: number;
  attackersAlive: number;
  defendersAlive: number;
  attackerEconomy: number;
  defenderEconomy: number;
}

/**
 * Apply one wheel notch to a scroll container, clamped to its scroll range.
 *
 * The scoreboard is `pointer-events:none` on purpose — it is held open with Tab
 * while the player still aims — which means the browser never delivers the wheel
 * to the `overflow-y:auto` table, so a tall co-op board was UNSCROLLABLE ("cannot
 * scroll with mousewheel"). The runtime forwards wheel here instead. Mutates
 * `el.scrollTop` and returns whether it actually scrolled, so the caller only
 * `preventDefault()`s (and stops the wheel reaching the game) when the board
 * consumed it; an empty board that cannot scroll passes the wheel straight
 * through. Pure over a structural `{scrollTop, scrollHeight, clientHeight}`, so it
 * is testable without layout.
 */
export function scoreboardWheelScroll(
  el: { scrollTop: number; scrollHeight: number; clientHeight: number },
  deltaY: number,
): boolean {
  const maxScroll = el.scrollHeight - el.clientHeight;
  if (maxScroll <= 0) return false;
  const next = el.scrollTop + deltaY;
  el.scrollTop = next < 0 ? 0 : next > maxScroll ? maxScroll : next;
  return true;
}

export class Scoreboard {
  /**
   * The one grid definition both scoreboards share.
   *
   * The FFA and Drift Bomb tables are different column sets over the same
   * surface, and each used to carry its own `grid-template-columns` string
   * inline. Two copies of a layout is two places to forget a `gap` change.
   *
   * Seven tracks: a wide name column, five numeric ones, a wide equipment
   * column. The Drift Bomb table has five columns and renders into the same
   * template — the trailing tracks simply stay empty, which is why both
   * tables keep their numbers on the same vertical rules instead of each
   * drifting into its own rhythm.
   */
  private static readonly GRID = 'display:grid;grid-template-columns:2fr repeat(5,1fr) 2fr;gap:10px 14px;padding:8px 14px;';

  // Derived from GRID at call time rather than in a field initialiser, so the
  // header, the rows and the template can never be out of step with each other.
  private static headerGrid(): string {
    return `${Scoreboard.GRID}border-bottom:1px solid ${OGUI.borderDim};color:${OGUI.textSec};font-size:9px;letter-spacing:1.5px;text-transform:uppercase;`;
  }

  /** FFA columns: name, kills, deaths, ping, level, health, equipment. */
  private static readonly FFA_COLUMNS: ReadonlyArray<[string, 'left' | 'right']> = [
    ['Player', 'left'],
    ['K', 'right'],
    ['D', 'right'],
    ['Ping', 'right'],
    ['Lvl', 'right'],
    ['HP', 'right'],
    ['Equipment', 'left'],
  ];

  /** Drift Bomb columns: team, rounds won, alive, economy, objective. */
  private static readonly DRIFT_COLUMNS: ReadonlyArray<[string, 'left' | 'right']> = [
    ['Team', 'left'],
    ['Rounds Won', 'right'],
    ['Alive', 'right'],
    ['Economy', 'right'],
    ['Objective', 'right'],
  ];

  /**
   * One row's shell.
   *
   * Numbers are right-aligned and set in tabular figures, so a column of
   * scores is a column: the eye compares digit positions instead of
   * re-measuring each cell's width. Ping carries its unit in the cell, because
   * a bare `42` in a column headed "Ping" is a number nobody can act on.
   */
  private static rowGrid(isLead: boolean, isAlternate: boolean): string {
    return `${Scoreboard.GRID}border-left:3px solid ${isLead ? OGUI.borderSel : 'transparent'};background:${isAlternate ? OGUI.bgRow : 'transparent'};font-size:11px;font-variant-numeric:tabular-nums;`;
  }

  /** A single cell. Text-only, so network-supplied names cannot become markup. */
  private static _cell(text: string, align: 'left' | 'right', color: string): HTMLSpanElement {
    const span = document.createElement('span');
    span.textContent = text;
    span.style.color = color;
    span.style.textAlign = align;
    // Long equipment strings must not blow out the column width.
    span.style.overflow = 'hidden';
    span.style.textOverflow = 'ellipsis';
    span.style.whiteSpace = 'nowrap';
    return span;
  }

  private stateManager: StateManager;
  private root: HTMLDivElement;
  private titleEl: HTMLDivElement;
  private metaEl: HTMLDivElement;
  private tableEl: HTMLDivElement;
  private footerEl: HTMLDivElement;
  private visible = false;
  private unsubscribeFns: Array<() => void> = [];
  private keyDownHandler: ((event: KeyboardEvent) => void) | null = null;
  private keyUpHandler: ((event: KeyboardEvent) => void) | null = null;
  private wheelHandler: ((event: WheelEvent) => void) | null = null;

  constructor(stateManager: StateManager) {
    this.stateManager = stateManager;
    this.root = document.createElement('div');
    this.titleEl = document.createElement('div');
    this.metaEl = document.createElement('div');
    this.tableEl = document.createElement('div');
    this.footerEl = document.createElement('div');

    this._applyRootStyle();
    this._applyTitleStyle();
    this._applyMetaStyle();
    this._applyTableStyle();
    this._applyFooterStyle();

    this.titleEl.textContent = 'Scoreboard';
    // Sentence case with a key cap, rather than the shouty "TAB: Hold to view
    // scoreboard" — the player is already holding the key to read this.
    this.footerEl.textContent = 'Hold Tab to view  ·  Release to dismiss';

    this.root.appendChild(this.titleEl);
    this.root.appendChild(this.metaEl);
    this.root.appendChild(this.tableEl);
    this.root.appendChild(this.footerEl);
    document.body.appendChild(this.root);

    this.hide();
    this._attachState();
    this._attachKeyboard();
    this.render();
  }

  show(): void {
    this.visible = true;
    this.root.style.display = 'flex';
    this.render();
  }

  hide(): void {
    this.visible = false;
    this.root.style.display = 'none';
  }

  destroy(): void {
    this.hide();
    while (this.unsubscribeFns.length > 0) this.unsubscribeFns.pop()?.();
    if (this.keyDownHandler) window.removeEventListener('keydown', this.keyDownHandler);
    if (this.keyUpHandler) {
      window.removeEventListener('keyup', this.keyUpHandler);
      // Registered in `_attachKeyboard` alongside the keyup handler.
      window.removeEventListener('blur', this.keyUpHandler as EventListener);
    }
    if (this.wheelHandler) window.removeEventListener('wheel', this.wheelHandler);
    this.root.remove();
  }

  render(): void {
    const activeGameMode = this.stateManager.get('game.mode');
    if (activeGameMode === 'drift_bomb') {
      this.renderDriftBomb();
      return;
    }

    const roster = (this.stateManager.get('game.players') as PlayerRuntimeState[] | undefined) ?? [];
    // HUD-004: the local player must ALWAYS appear. In solo/offline no server roster
    // populates `game.players` (it stays empty), so Tab used to show a blank board and
    // the player saw nobody at all. Synthesise the local row from the persisted
    // `players.local.*` session when the roster is missing them — in a real co-op the
    // roster already carries the local player (with the real name) and this is a no-op.
    const localId = this._resolveLocalId();
    if (localId && !roster.some((p) => p.id === localId)) {
      const localName = this.stateManager.get('players.local.name');
      const resolved = typeof localName === 'string' && localName.trim() && localName !== 'Player'
        ? localName.trim()
        : localId;
      roster.push(createDefaultPlayerState(localId, resolved));
    }
    const players = sortPlayersForScoreboard(roster);
    const round = (this.stateManager.get('game.round') as RoundState | undefined) ?? null;

    const seconds = round ? Math.max(0, Math.ceil(round.timeRemainingMs / 1000)) : 0;
    // HUD-004: the mode word is read from `game.mode`, not hardcoded. A co-op
    // frontier session used to read "FFA · …" — the free-for-all placeholder label
    // next to a persistent world that has no kills to limit.
    const modeLabel = Scoreboard._modeLabel(String(activeGameMode ?? ''));
    this.metaEl.textContent = round
      ? `${modeLabel}   ·   Round ${round.roundNumber}   ·   ${String(round.status)}   ·   Kill limit ${round.killLimit}   ·   ${seconds}s`
      : `${modeLabel}   ·   Waiting for round data`;

    this.tableEl.textContent = '';

    const header = document.createElement('div');
    header.style.cssText = Scoreboard.headerGrid();
    for (const [label, align] of Scoreboard.FFA_COLUMNS) {
      header.appendChild(Scoreboard._cell(label, align, OGUI.textSec));
    }
    this.tableEl.appendChild(header);

    if (players.length === 0) {
      const empty = document.createElement('div');
      empty.style.cssText = `padding:18px 14px;color:${OGUI.textDim};text-align:center;`;
      empty.textContent = 'No players in match';
      this.tableEl.appendChild(empty);
      return;
    }

    players.forEach((player, index) => {
      const row = document.createElement('div');
      const isLeader = index === 0;
      row.style.cssText = Scoreboard.rowGrid(isLeader, index % 2 === 0);
      // The leader's marker is a left rule, not a colour change on the text:
      // the text colour is already carrying the dead/alive state.
      const cells: Array<[string, 'left' | 'right']> = [
        [`${this._displayName(player)}${player.dead ? '  [dead]' : ''}`, 'left'],
        [String(player.kills), 'right'],
        [String(player.deaths), 'right'],
        [`${player.ping} ms`, 'right'],
        [String(player.level), 'right'],
        [String(player.health), 'right'],
        [player.equipment.join(', '), 'left'],
      ];
      for (const [value, align] of cells) {
        row.appendChild(Scoreboard._cell(value, align, isLeader ? OGUI.textWhite : OGUI.textSec));
      }
      this.tableEl.appendChild(row);
    });
  }

  /**
   * A readable label for a mode id. The table once hardcoded "FFA" beside
   * whatever mode was live, so a co-op frontier read as the free-for-all
   * placeholder it is not (HUD-004). A known id maps to its display name; an
   * unknown one is humanised (`split_mode` → `Split Mode`) rather than defaulted
   * to a competitive label — a black-hole default to "FFA" is what hid the bug.
   */
  private static readonly MODE_LABELS: Readonly<Record<string, string>> = {
    ffa: 'Free For All',
    freeplay: 'Freeplay',
    horde: 'Horde',
    survival: 'Survival',
    drift_bomb: 'Drift Bomb',
    sandbox: 'Sandbox',
  };

  private static _modeLabel(mode: string): string {
    const known = Scoreboard.MODE_LABELS[mode];
    if (known) return known;
    if (!mode) return 'Match';
    return mode
      .split(/[_\s]+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ');
  }

  /** The runtime player id of the local player; null before a session is live. */
  private _resolveLocalId(): string | null {
    const id = this.stateManager.get('players.local.id');
    return typeof id === 'string' && id.length > 0 ? id : null;
  }

  /**
   * The name shown for a row. A row whose `name` equals its own `id` carries the
   * upstream id-fallback — a minted `guest_…` / `freeplay…` the player never
   * typed, which is the literal "guest_xxx on the Tab scoreboard" (HUD-004). The
   * LOCAL such row prefers the persisted session name (`players.local.name`); any
   * other id-fallback row falls back to a stable short form of its id. A real
   * name — from the server roster, which echoes the `profile.name` the menu sends
   * on host/join — passes through untouched, so a signed-in co-op shows real
   * names the moment the roster arrives.
   */
  private _displayName(player: PlayerRuntimeState): string {
    const raw = typeof player.name === 'string' ? player.name.trim() : '';
    if (raw && raw !== player.id) return raw;
    if (player.id === this._resolveLocalId()) {
      const session = this.stateManager.get('players.local.name');
      if (typeof session === 'string' && session.trim() !== '' && session !== 'Player') {
        return session.trim();
      }
      return 'You';
    }
    return player.id ? `Player ${player.id.slice(-4)}` : (raw || 'Player');
  }

  private renderDriftBomb(): void {
    const driftState = (this.stateManager.get('driftBomb.scoreboard') as DriftBombScoreboardState | null) ?? null;
    if (!driftState) {
      this.metaEl.textContent = 'Drift Bomb  |  Waiting for round data';
      this.tableEl.textContent = '';
      return;
    }

    const seconds = Math.max(0, Math.ceil(driftState.phaseTimeRemaining));
    this.metaEl.textContent = `Drift Bomb  |  Round ${driftState.roundNumber}  |  ${driftState.phase}  |  ${seconds}s`;

    this.tableEl.textContent = '';
    const header = document.createElement('div');
    header.style.cssText = Scoreboard.headerGrid();
    for (const [label, align] of Scoreboard.DRIFT_COLUMNS) {
      header.appendChild(Scoreboard._cell(label, align, OGUI.textSec));
    }
    this.tableEl.appendChild(header);

    // `rowIndex` is the zebra position, not the team side. The two teams are
    // attacker and defender, NOT first and second in a list, so tying the
    // stripe to the team would mean the defenders row is the only one in the
    // table without a background — which reads as "this team is disabled".
    const row = (
      label: string,
      rounds: number,
      alive: number,
      economy: number,
      objective: string,
      isLead: boolean,
      rowIndex: number,
    ): void => {
      const el = document.createElement('div');
      el.style.cssText = Scoreboard.rowGrid(isLead, rowIndex % 2 === 0);
      const cells: Array<[string, 'left' | 'right']> = [
        [label, 'left'],
        [String(rounds), 'right'],
        [String(alive), 'right'],
        [`$${economy}`, 'right'],
        [objective, 'right'],
      ];
      for (const [value, align] of cells) {
        el.appendChild(Scoreboard._cell(value, align, isLead ? OGUI.textWhite : OGUI.textSec));
      }
      this.tableEl.appendChild(el);
    };

    row('Attackers', driftState.attackersRoundsWon, driftState.attackersAlive, driftState.attackerEconomy, 'Plant', true, 0);
    row('Defenders', driftState.defendersRoundsWon, driftState.defendersAlive, driftState.defenderEconomy, 'Defuse', false, 1);
  }

  private _attachState(): void {
    this.unsubscribeFns.push(this.stateManager.subscribe('game.players', () => {
      if (this.visible) this.render();
    }));
    // The local row's name resolves from `players.local.id` / `.name`; when the
    // session name lands after the roster does, the held scoreboard must refresh
    // or it keeps the id it rendered first (HUD-004).
    this.unsubscribeFns.push(this.stateManager.subscribe('players.local.id', () => {
      if (this.visible) this.render();
    }));
    this.unsubscribeFns.push(this.stateManager.subscribe('players.local.name', () => {
      if (this.visible) this.render();
    }));
    this.unsubscribeFns.push(this.stateManager.subscribe('game.round', () => {
      if (this.visible) this.render();
    }));
    this.unsubscribeFns.push(this.stateManager.subscribe('game.mode', () => {
      if (this.visible) this.render();
    }));
    this.unsubscribeFns.push(this.stateManager.subscribe('driftBomb.scoreboard', () => {
      if (this.visible) this.render();
    }));
  }

  private _attachKeyboard(): void {
    // Tab is a HOLD gesture: the scoreboard appears on keydown and disappears
    // on keyup. A keyup that never arrives (window blur, focus change mid-hold)
    // would otherwise leave the overlay stuck open over a live match, so the
    // blur path clears it too.
    this.keyDownHandler = (event: KeyboardEvent) => {
      if (isActionBindingActive(event, 'scoreboard')) {
        event.preventDefault();
        this.show();
      }
      if (event.key === 'Escape' && this.visible) {
        this.hide();
      }
    };
    this.keyUpHandler = (event: KeyboardEvent) => {
      if (isActionBindingActive(event, 'scoreboard')) {
        event.preventDefault();
        this.hide();
      }
    };
    window.addEventListener('keydown', this.keyDownHandler);
    window.addEventListener('keyup', this.keyUpHandler);
    // Same reference, different event type: `blur` carries no `key`, which is
    // exactly the point — the keyup we are waiting for will never arrive.
    window.addEventListener('blur', this.keyUpHandler as EventListener);

    // Wheel scroll, while held. The panel is `pointer-events:none` (aiming is
    // live under a held Tab), so the browser never delivers the wheel to the
    // scrolling table — a tall co-op board was unscrollable. Forward it here, and
    // only consume the wheel when the table actually scrolls, so an empty board
    // lets the wheel through untouched.
    this.wheelHandler = (event: WheelEvent) => {
      if (!this.visible) return;
      if (scoreboardWheelScroll(this.tableEl, event.deltaY)) {
        event.preventDefault();
      }
    };
    window.addEventListener('wheel', this.wheelHandler, { passive: false });
  }

  private _applyRootStyle(): void {
    const style = this.root.style;
    style.position = 'fixed';
    style.top = '32px';
    style.left = '50%';
    style.transform = 'translateX(-50%)';
    style.width = 'min(960px, 92vw)';
    // The root must NOT clip. It used to carry `overflow: hidden` AND a
    // `max-height`, which meant the header and footer were painted outside the
    // box whenever the player list was long enough to hit the cap — the score
    // table scrolled while the title scrolled out of existence. Only the table
    // scrolls.
    style.display = 'flex';
    style.flexDirection = 'column';
    style.zIndex = '9200';
    style.border = `1px solid ${OGUI.border}`;
    style.background = OGUI.bgBase;
    style.backdropFilter = 'blur(4px)';
    style.boxShadow = OGUI_SHADOW.panel;
    style.fontFamily = OGUI.font;
    style.userSelect = 'none';
    // Non-interactive by design: the scoreboard is held open with Tab while
    // the player still has to be able to aim.
    style.pointerEvents = 'none';
    // The corner radius is the one place this panel deviates from the strictly
    // square OGUI look, and it is deliberate: it separates a transient overlay
    // from the static panels without adding a second border.
    style.borderRadius = OGUI_RADIUS.md;
  }

  private _applyTitleStyle(): void {
    const style = this.titleEl.style;
    style.padding = '14px 18px 4px';
    style.color = OGUI.textHead;
    style.fontSize = '13px';
    style.fontWeight = 'bold';
    // 18px + 4px tracking is a display size for a HUD overlay, not a panel
    // header; at that size it competes with the numbers it is labelling.
    style.letterSpacing = '4px';
    style.textTransform = 'uppercase';
  }

  private _applyMetaStyle(): void {
    const style = this.metaEl.style;
    style.padding = '0 18px 12px';
    style.color = OGUI.textSec;
    style.fontSize = '10px';
    style.letterSpacing = '1px';
    // The score column is read as a column, not a sentence.
    style.fontVariantNumeric = 'tabular-nums';
  }

  private _applyTableStyle(): void {
    const style = this.tableEl.style;
    style.display = 'flex';
    style.flexDirection = 'column';
    style.overflowY = 'auto';
    // The scroll cap belongs here, on the element that actually scrolls.
    style.maxHeight = '62vh';
  }

  private _applyFooterStyle(): void {
    const style = this.footerEl.style;
    style.padding = '10px 18px 12px';
    style.color = OGUI.textDim;
    style.fontSize = '10px';
    style.letterSpacing = '1px';
    // A rule above the hint separates the data from the chrome, so the last
    // row does not read as part of the hint.
    style.borderTop = `1px solid ${OGUI.borderDim}`;
  }
}