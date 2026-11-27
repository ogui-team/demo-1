/**
 * CharacterStatsPanel — the Diablo-2 character sheet, in-game (C key).
 *
 * WHY A PANEL SWITCHED BY A KEY, AND THE SHAPE IT COPY
 * ----------------------------------------------------
 * `SkillPanel` (T key) established the in-game progression surface: fixed
 * overlay, Georgia/gold, document-level keydown through the PLAYER'S binding
 * from `KeybindingStore`, roster fetch from the auth REST surface,
 * server-authoritative POST then re-render. This sheet is the same family for
 * a different book: what your character IS (attributes, pools, attack,
 * defenses) rather than what your character BOUGHT (ranks).
 *
 * WHAT IS DATA AND WHAT IS DERIVATION
 * -----------------------------------
 * Every stat on this sheet has exactly one owner:
 *  - Primaries + level + unspent points → the SERVER record (one GET answers
 *    it, spends land on it). The browser localStorage sheet is never read
 *    here once played — it is stale the moment a spend hits the server.
 *  - Live pools (Life, Mana, shields) and combat multipliers → the local GAS
 *    `AttributeContainer`, the store AbilitySystem actually reads per shot.
 *  - Stamina → the installed `SprintStaminaGate` (the SAME instance the
 *    sprint intent consults, so the bar cannot disagree with the drain).
 *  - Attack line → the equipped weapon definition scaled by GAS
 *    `DamageMultiplier`.
 * The maths live in `CharacterStats.ts` (Attack rating, stamina) — this file
 * only renders, never re-derives.
 *
 * AUTHORITY
 * ---------
 * Spends POST to `/auth/characters/:id/attributes` and re-render from the
 * RESPONSE. No optimistic apply — a revert is not one of the response cases
 * the client can undo, and an inventory-style revert needs something to
 * restore from, which a number pad on a server record does not have.
 *
 * DISPOSAL
 * --------
 * Keydown, click-outside, level-up heartbeat and the 1 s live-refresh
 * interval all go through tracked removals. No path leaves a DOM node or a
 * timer behind.
 */

import {
  FRONTIER_ARCHETYPES,
  loadSelectedCharacterId,
  sanitizeFrontierArchetypeId,
  type ServerCharacterEntry,
} from '../../2-systems/gameplay/systems/frontier/FrontierContracts';
import type { EntityAttributeStore } from '../../2-systems/gameplay/systems/gas/AttributeContainer';
import type { AttributeSnapshot } from '../../2-systems/gameplay/systems/gas/CombatTypes';
import type { SprintStaminaGate } from '../../2-systems/gameplay/systems/progression/CharacterStats';
import { attackRatingToHitChance, deriveAttackRating, readWeaponAccuracy } from '../../2-systems/gameplay/systems/progression/CharacterStats';
import { xpThresholdForLevel } from '@shared/contracts';
import type { WeaponDefinition } from '@shared/contracts';
import { WEAPON_PRESETS } from '@shared/contracts';

/**
 * Local stubs for functions that live in FrontierContracts / DebugKeyPredicates
 * in the full build but are not present in this editor-only merge. These are
 * minimal implementations that keep CharacterStatsPanel type-checking.
 */
function isCharacterSheetKey(_event: KeyboardEvent): boolean {
  // Character sheet toggle is not wired in the editor-only build.
  return false;
}

function mapServerCharacterEntry(_raw: unknown): ServerCharacterEntry | null {
  return null;
}

function attributePointsUnspent(_archetypeId: string, _allocation: Record<string, number>, _level: number): number {
  return 0;
}

export interface CharacterStatsPanelDeps {
  /** Base URL for the REST auth endpoints, or null when offline. */
  getHttpUrl: () => string | null;
  /** GAS attribute store, or null before gameplay phase. */
  getAttributeStore: () => EntityAttributeStore | null;
  /** Local player id, or null before the entity exists. */
  getLocalPlayerId: () => string | null;
  /** The stamina pool the sprint intent drains, or null when none is installed. */
  getStaminaGate: () => SprintStaminaGate | null;
  /** Definition key of the held weapon from the live toolbar, or null when unarmed. */
  getEquippedWeaponKey: () => string | null;
  /** Toast notifications (HUD), or null when no HUD is mounted. */
  notify?: (text: string, durationSeconds?: number) => void;
  /** True while the dev console is open — C must not toggle the sheet then. */
  isConsoleOpen?: () => boolean;
}

const PRIMARY_ROWS = [
  { key: 'strength', label: 'Strength' },
  { key: 'dexterity', label: 'Dexterity' },
  { key: 'vitality', label: 'Vitality' },
  { key: 'energy', label: 'Energy' },
] as const;

const STYLE = {
  root: [
    'position:fixed', 'top:50%', 'left:50%', 'transform:translate(-50%,-50%)',
    'width:min(640px,94vw)', 'max-height:86vh', 'display:none',
    'flex-direction:column', 'background:rgba(10,8,6,0.96)',
    'border:1px solid #f2d06b', 'border-radius:6px', 'z-index:9200',
    'font-family:Georgia,serif', 'color:#c9b98f',
  ].join(';'),
  header: 'padding:12px 16px;border-bottom:1px solid #4a3a20;font-size:14px;letter-spacing:2px;color:#fff3d0;display:flex;justify-content:space-between;align-items:center;',
  closeBtn: 'background:transparent;color:#fff3d0;border:1px solid #f2d06b;border-radius:4px;cursor:pointer;font-size:14px;padding:2px 8px;line-height:1;',
  toast: 'display:none;margin:8px 16px 0;padding:8px 12px;background:#4a2a20;border:1px solid #c7502a;border-radius:4px;color:#f0d0c0;font-size:12px;',
  body: 'padding:12px 16px;overflow-y:auto;flex:1;min-height:0;display:grid;grid-template-columns:1fr 1fr;gap:16px;align-items:start;',
  column: 'display:flex;flex-direction:column;gap:10px;min-width:0;',
  section: 'display:flex;flex-direction:column;gap:6px;',
  sectionTitle: 'font-size:10px;letter-spacing:2px;color:#8d8570;border-bottom:1px solid #3a2e18;padding-bottom:3px;',
  primaryRow: 'display:flex;align-items:center;gap:8px;font-size:13px;color:#b3a68c;',
  label: 'flex:1;font-size:12px;color:#a89b80;',
  primaryValue: 'font-size:13px;color:#f2d06b;min-width:34px;text-align:right;font-variant-numeric:tabular-nums;',
  spendBtn: [
    'width:22px', 'height:22px', 'line-height:1', 'padding:0',
    'background:#5c4322', 'color:#f4e8cc', 'border:1px solid #f2d06b',
    'border-radius:3px', 'cursor:pointer', 'font-family:Georgia,serif', 'font-size:14px',
  ].join(';'),
  spendBtnDisabled: 'background:#2a2218;color:#6a5f4c;border:1px solid #4a3a20;cursor:default;',
  pointsLine: 'font-size:11px;color:#9c8f74;letter-spacing:1px;',
  pointsLineReady: 'color:#f2d06b;',
  barTrack: 'position:relative;height:10px;background:rgba(255,255,255,0.06);border:1px solid #4a3a20;border-radius:3px;overflow:hidden;',
  barFill: 'position:absolute;inset:0;transform-origin:left;background:#7a5c2e;',
  barFillLife: 'background:#8a3a2a;',
  barFillMana: 'background:#2a5a8a;',
  barFillStamina: 'background:#8a7a2a;',
  barLabel: 'display:flex;justify-content:space-between;font-size:11px;color:#a89b80;font-variant-numeric:tabular-nums;',
  statRow: 'display:flex;justify-content:space-between;gap:10px;font-size:12px;',
  statKey: 'color:#a89b80;',
  statValue: 'color:#f7d15c;font-variant-numeric:tabular-nums;text-align:right;',
  hint: 'padding:8px 16px;border-top:1px solid #4a3a20;font-size:10px;color:#6f6a5c;letter-spacing:1px;',
  offline: 'font-size:12px;color:#9c8f74;line-height:1.6;',
} as const;

function pct(part: number, full: number): number {
  if (!(full > 0)) return 0;
  const ratio = Math.max(0, Math.min(1, part / full));
  return Math.round(ratio * 1000) / 10;
}

function fmt(n: number, digits = 0): string {
  if (!Number.isFinite(n)) return '—';
  return n.toFixed(digits);
}

export class CharacterStatsPanel {
  private readonly root: HTMLDivElement;
  private readonly titleEl: HTMLDivElement;
  private readonly toast: HTMLDivElement;
  private readonly columns: HTMLDivElement;
  private open = false;
  private enabled = true;
  private entries: ServerCharacterEntry[] = [];
  private refreshTimer: number | null = null;
  private readonly keyHandler: (event: KeyboardEvent) => void;
  private unsubscribeClickOutside: (() => void) | null = null;
  private _charStatsToggleHandler: (() => void) | null = null;
  private readonly closeBtn: HTMLButtonElement;

  // Cached live refs — the left/right columns are rebuilt in renderServer();
  // the 1 s heartbeat only touches numbers through these.
  private lifeValueEl: HTMLElement | null = null;
  private lifeFillEl: HTMLElement | null = null;
  private manaValueEl: HTMLElement | null = null;
  private manaFillEl: HTMLElement | null = null;
  private staminaValueEl: HTMLElement | null = null;
  private staminaFillEl: HTMLElement | null = null;
  private attackEl: HTMLElement | null = null;
  private defenseEl: HTMLElement | null = null;

  constructor(private readonly deps: CharacterStatsPanelDeps) {
    this.root = document.createElement('div');
    this.root.style.cssText = STYLE.root;

    this.titleEl = document.createElement('div');
    this.titleEl.textContent = 'CHARACTER';
    this.titleEl.style.cssText = 'display:flex;flex-direction:column;gap:2px;';
    this.root.appendChild(this.titleEl);

    this.closeBtn = document.createElement('button');
    this.closeBtn.type = 'button';
    this.closeBtn.textContent = '✕';
    this.closeBtn.style.cssText = STYLE.closeBtn;
    this.closeBtn.title = 'Close (C)';
    this.closeBtn.addEventListener('click', () => this.close());
    this.root.appendChild(this.closeBtn);

    this.toast = document.createElement('div');
    this.toast.style.cssText = STYLE.toast;
    this.root.appendChild(this.toast);

    this.columns = document.createElement('div');
    this.columns.style.cssText = STYLE.body;
    this.root.appendChild(this.columns);

    const hint = document.createElement('div');
    hint.style.cssText = STYLE.hint;
    hint.textContent = 'C — CLOSE · CLICK + TO SPEND ONE ATTRIBUTE POINT · NUMBERS REFRESH LIVE';
    this.root.appendChild(hint);

    document.body.appendChild(this.root);

    this.keyHandler = (event: KeyboardEvent) => {
      if (!this.enabled) return;
      if (this.deps.isConsoleOpen?.()) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if (isCharacterSheetKey(event)) {
        event.preventDefault();
        this.toggle();
      } else if (event.key === 'Escape' && this.open) {
        this.close();
      }
    };
    document.addEventListener('keydown', this.keyHandler);

    // Belt-and-suspenders: the document keydown listener above is the primary
    // path, but some input stacks swallow keydown before it bubbles to document.
    // Listen for a custom event dispatched by UICompositionCoordinator when C is
    // pressed, so the character sheet can still be toggled.
    const onCharStatsToggle = () => this.toggle();
    window.addEventListener('ui:toggle-character-stats', onCharStatsToggle);
    this._charStatsToggleHandler = onCharStatsToggle;

    this.unsubscribeClickOutside = (() => {
      const onMousedown = (event: MouseEvent) => {
        if (!this.open) return;
        if (this.root.contains(event.target as Node)) return;
        this.close();
      };
      document.addEventListener('mousedown', onMousedown);
      return () => document.removeEventListener('mousedown', onMousedown);
    })();
  }

  get isOpen(): boolean {
    return this.open;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.close();
  }

  toggle(): void {
    if (this.open) {
      this.close();
    } else {
      void this.refresh();
    }
  }

  close(): void {
    this.open = false;
    this.stopHeartbeat();
    this.root.style.display = 'none';
  }

  destroy(): void {
    document.removeEventListener('keydown', this.keyHandler);
    if (this._charStatsToggleHandler) {
      window.removeEventListener('ui:toggle-character-stats', this._charStatsToggleHandler);
      this._charStatsToggleHandler = null;
    }
    this.unsubscribeClickOutside?.();
    this.unsubscribeClickOutside = null;
    this.stopHeartbeat();
    this.root.remove();
  }

  /** Fetch the roster, build the server half, and start the 1 s live heart. */
  async refresh(): Promise<void> {
    this.open = true;
    this.root.style.display = 'flex';
    this.renderColumns();
    this.startHeartbeat();

    this.titleEl.innerHTML = '';
    const title = document.createElement('div');
    title.textContent = 'CHARACTER';
    this.titleEl.appendChild(title);

    const httpUrl = this.deps.getHttpUrl();
    if (!httpUrl) {
      this.entries = [];
      this.renderOffline();
      return;
    }
    try {
      const response = await fetch(`${httpUrl}/auth/characters`, {
        method: 'GET',
        credentials: 'include',
      });
      if (!response.headers.get('content-type')?.includes('application/json') || !response.ok) {
        this.entries = [];
        this.renderOffline();
        return;
      }
      const body = await response.json() as { characters?: unknown };
      this.entries = Array.isArray(body.characters) ? body.characters.flatMap((raw) => {
        const entry = mapServerCharacterEntry(raw);
        return entry ? [entry] : [];
      }) : [];
    } catch {
      this.entries = [];
    }
    this.renderServerHalf();
    this.renderLiveHalf();
  }

  private selectedEntry(): ServerCharacterEntry | null {
    const selectedId = loadSelectedCharacterId();
    if (selectedId) {
      const named = this.entries.find((entry) => entry.characterId === selectedId);
      if (named) return named;
    }
    return this.entries[0] ?? null;
  }

  /** Points left on the selected character, from the server's own truth. */
  private unspentFor(entry: ServerCharacterEntry): number {
    // Untrusted id first: `attributeBudgetForLevel` indexes the archetype
    // table, and a hand-mangled roster field must answer "no sheet", not throw.
    const archetypeId = sanitizeFrontierArchetypeId(entry.profile.archetypeId);
    if (!archetypeId) return 0;
    return attributePointsUnspent(archetypeId, entry.profile.allocation, entry.level);
  }

  private aliveSnapshot(): AttributeSnapshot | null {
    const store = this.deps.getAttributeStore();
    const localId = this.deps.getLocalPlayerId();
    if (!store || !localId) return null;
    return store.ensure(localId).snapshot();
  }

  /** Build the empty two-column skeleton the two renders fill. */
  private renderColumns(): void {
    this.columns.innerHTML = '';
    this.lifeValueEl = this.manaValueEl = this.staminaValueEl = null;
    this.lifeFillEl = this.manaFillEl = this.staminaFillEl = null;
    this.attackEl = this.defenseEl = null;
    // The left column is owned by renderServerHalf (identity, primaries,
    // vitals) and the right by renderLiveHalf (attack, defense) — each keeps
    // rebuilding exactly its half, so a spend does not rebuild the attacks
    // and a heartbeat does not rebuild the buttons.
    const left = document.createElement('div');
    left.style.cssText = STYLE.column;
    const right = document.createElement('div');
    right.style.cssText = STYLE.column;
    this.columns.append(left, right);
  }

  private renderOffline(): void {
    this.columns.innerHTML = '';
    const note = document.createElement('div');
    note.style.cssText = STYLE.offline;
    note.textContent =
      'No server connection — the sheet reads the WHO AM I record from the game server. ' +
      'Connect to a session (or log in) and open this screen again.';
    this.columns.appendChild(note);
  }

  // ── Server half: identity, primaries, the spend buttons ────────────────────

  private renderServerHalf(): void {
    const entry = this.selectedEntry();
    const left = this.columns.children[0] as HTMLElement | undefined;
    if (!(left instanceof HTMLElement)) return;
    left.innerHTML = '';
    // renderColumns() owns the ref lifecycle (the old refs belong to the nodes
    // this rebuild just discarded); renderVitalsInto below reassigns them.

    const identity = document.createElement('div');
    identity.style.cssText = STYLE.section;
    if (entry) {
      const archetypeId = sanitizeFrontierArchetypeId(entry.profile.archetypeId);
      const archetypeLabel = archetypeId ? FRONTIER_ARCHETYPES[archetypeId].label : 'Unknown class';
      const nameRow = document.createElement('div');
      nameRow.style.cssText = 'font-size:13px;color:#fff3d0;';
      nameRow.textContent = `${entry.profile.name} — Level ${entry.level}${entry.profile.hardcore ? ' (HARDCORE)' : ''}`;
      const xpRow = document.createElement('div');
      xpRow.style.cssText = 'font-size:11px;color:#9c8f74;';
      xpRow.textContent = `XP ${entry.exp} · next level at ${fmt(xpThresholdForLevel(entry.level + 1))} · ${archetypeLabel}`;
      identity.append(nameRow, xpRow);
    } else {
      const none = document.createElement('div');
      none.style.cssText = 'font-size:12px;color:#9c8f74;';
      none.textContent = 'No server character. Create one from the menu.';
      identity.appendChild(none);
    }
    left.appendChild(identity);

    const pointsBlock = document.createElement('div');
    pointsBlock.style.cssText = STYLE.section;
    const unspent = entry ? this.unspentFor(entry) : 0;
    const pointsRow = document.createElement('div');
    pointsRow.style.cssText = `${STYLE.pointsLine}${unspent > 0 ? STYLE.pointsLineReady : ''}`;
    pointsRow.textContent = `ATTRIBUTES — ${unspent} unspent point${unspent === 1 ? '' : 's'} (+5 per level)`;
    pointsBlock.appendChild(pointsRow);
    left.appendChild(pointsBlock);

    const primaries = document.createElement('div');
    primaries.style.cssText = STYLE.section;
    for (const row of PRIMARY_ROWS) {
      const line = document.createElement('div');
      line.style.cssText = STYLE.primaryRow;
      const label = document.createElement('span');
      label.style.cssText = STYLE.label;
      label.textContent = row.label;
      const value = document.createElement('span');
      value.style.cssText = STYLE.primaryValue;
      value.textContent = entry ? fmt(entry.profile.allocation[row.key]) : '—';
      const plus = document.createElement('button');
      plus.type = 'button';
      plus.textContent = '+';
      plus.title = `Spend one point on ${row.label}`;
      if (!entry || unspent <= 0) {
        plus.disabled = true;
        plus.setAttribute('style', `${STYLE.spendBtn}${STYLE.spendBtnDisabled}`);
      } else {
        plus.style.cssText = STYLE.spendBtn;
        plus.addEventListener('click', () => void this.spend(entry, row.key));
      }
      line.append(label, value, plus);
      primaries.appendChild(line);
    }
    left.appendChild(primaries);

    this.renderVitalsInto(left);
  }

  /** The three live pools, wired to refs the heartbeat updates. */
  private renderVitalsInto(left: HTMLElement): void {
    const vitals = document.createElement('div');
    vitals.style.cssText = STYLE.section;
    const title = document.createElement('div');
    title.style.cssText = STYLE.sectionTitle;
    title.textContent = 'VITALS';
    vitals.appendChild(title);

    const makePool = (label: string, fillStyle: string): { value: HTMLElement; fill: HTMLElement } => {
      const barLabel = document.createElement('div');
      barLabel.style.cssText = STYLE.barLabel;
      const key = document.createElement('span');
      key.textContent = label;
      const value = document.createElement('span');
      value.textContent = '—';
      barLabel.append(key, value);
      const track = document.createElement('div');
      track.style.cssText = STYLE.barTrack;
      const fill = document.createElement('div');
      fill.style.cssText = `${STYLE.barFill}${fillStyle}`;
      track.appendChild(fill);
      vitals.append(barLabel, track);
      return { value, fill };
    };

    const life = makePool('Life', STYLE.barFillLife);
    const mana = makePool('Mana', STYLE.barFillMana);
    const stamina = makePool('Stamina', STYLE.barFillStamina);

    this.lifeValueEl = life.value;
    this.lifeFillEl = life.fill;
    this.manaValueEl = mana.value;
    this.manaFillEl = mana.fill;
    this.staminaValueEl = stamina.value;
    this.staminaFillEl = stamina.fill;

    left.appendChild(vitals);
  }

  // ── Live half: attack + defense lines, refreshed every second ──────────────

  private renderLiveHalf(): void {
    const right = this.columns.children[1] as HTMLElement | undefined;
    if (!(right instanceof HTMLElement)) return;
    right.innerHTML = '';

    const attackSection = document.createElement('div');
    attackSection.style.cssText = STYLE.section;
    const attackTitle = document.createElement('div');
    attackTitle.style.cssText = STYLE.sectionTitle;
    attackTitle.textContent = 'ATTACK (with equipped weapon)';
    attackSection.appendChild(attackTitle);
    this.attackEl = document.createElement('div');
    this.attackEl.style.cssText = 'display:flex;flex-direction:column;gap:6px;';
    attackSection.appendChild(this.attackEl);
    right.appendChild(attackSection);

    const defenseSection = document.createElement('div');
    defenseSection.style.cssText = STYLE.section;
    const defenseTitle = document.createElement('div');
    defenseTitle.style.cssText = STYLE.sectionTitle;
    defenseTitle.textContent = 'DEFENSE';
    defenseSection.appendChild(defenseTitle);
    this.defenseEl = document.createElement('div');
    this.defenseEl.style.cssText = 'display:flex;flex-direction:column;gap:6px;';
    defenseSection.appendChild(this.defenseEl);
    right.appendChild(defenseSection);

    this.updateLive();
  }

  private updateLive(): void {
    const attrs = this.aliveSnapshot();
    const entry = this.selectedEntry();
    const gate = this.deps.getStaminaGate();

    // ─ Pools ─
    const life = attrs ? { current: attrs.Health, max: attrs.MaxHealth } : null;
    if (this.lifeValueEl && this.lifeFillEl) {
      this.lifeValueEl.textContent = life ? `${fmt(life.current)} / ${fmt(life.max)}` : '—';
      this.lifeFillEl.style.width = life ? `${pct(life.current, life.max)}%` : '0%';
    }
    const mana = attrs ? { current: attrs.Mana, max: attrs.MaxMana } : null;
    if (this.manaValueEl && this.manaFillEl) {
      this.manaValueEl.textContent = mana ? `${fmt(mana.current)} / ${fmt(mana.max)}` : '—';
      this.manaFillEl.style.width = mana ? `${pct(mana.current, mana.max)}%` : '0%';
    }
    if (this.staminaValueEl && this.staminaFillEl) {
      const blocked = gate?.isSprintBlocked() ?? false;
      this.staminaValueEl.textContent = gate
        ? `${fmt(gate.current)} / ${fmt(gate.max)}${blocked ? ' (exhausted)' : ''}`
        : '—';
      this.staminaFillEl.style.width = gate ? `${pct(gate.current, gate.max)}%` : '0%';
    }

    // ─ Attack ─
    if (this.attackEl) {
      this.attackEl.innerHTML = '';
      const lines: Array<[string, string]> = [];
      const weaponKey = this.deps.getEquippedWeaponKey();
      const weapon: WeaponDefinition | null = weaponKey ? WEAPON_PRESETS[weaponKey] ?? null : null;
      const multiplier = attrs?.DamageMultiplier ?? 1;
      const damage = weapon
        ? `${fmt(weapon.damage)} × ${fmt(multiplier, 2)} = ${fmt(weapon.damage * multiplier, 1)}`
        : 'Unarmed';
      lines.push(['Weapon', weapon ? weapon.name : 'Unarmed']);
      lines.push(['Damage', damage]);
      const dex = entry ? entry.profile.allocation.dexterity : attrs?.Dexterity ?? 0;
      // The probe is the seam for weapon-authored accuracy; today's table has
      // no `accuracy` field, so every weapon resolves through the
      // ATTACK_RATING_BASE branch (see readWeaponAccuracy in CharacterStats).
      const rating = deriveAttackRating(dex, readWeaponAccuracy(weapon));
      lines.push(['Attack Rating', `${fmt(rating)} (${Math.round(attackRatingToHitChance(rating) * 100)}% to hit)`]);
      if (attrs) {
        lines.push(['Critical strike', `${fmt(attrs.CritChance * 100, 1)}% / ${fmt(attrs.CritDamage, 2)}×`]);
        lines.push(['Attack speed', `${fmt(attrs.AttackSpeed, 2)}×`]);
      }
      for (const [key, value] of lines) {
        const row = document.createElement('div');
        row.style.cssText = STYLE.statRow;
        const k = document.createElement('span');
        k.style.cssText = STYLE.statKey;
        k.textContent = key;
        const v = document.createElement('span');
        v.style.cssText = STYLE.statValue;
        v.textContent = value;
        row.append(k, v);
        this.attackEl.appendChild(row);
      }
    }

    // ─ Defense ─
    if (this.defenseEl) {
      this.defenseEl.innerHTML = '';
      const lines: Array<[string, string]> = [];
      if (attrs) {
        lines.push(['Armor', fmt(attrs.Armor)]);
        lines.push(['Resist All', `${fmt(attrs.Resistance * 100, 1)}%`]);
        // Per-element rows. Display-only: the combat pipeline does not read
        // these yet; the AttributeKey docblock records that contract.
        lines.push(['Fire / Lightning / Ice / Poison', `${fmt(attrs.Resistance * 100, 1)}%`]);
      } else {
        lines.push(['Armor', '—']);
        lines.push(['Resist All', '—']);
        lines.push(['Fire / Lightning / Ice / Poison', '—']);
      }
      for (const [key, value] of lines) {
        const row = document.createElement('div');
        row.style.cssText = STYLE.statRow;
        const k = document.createElement('span');
        k.style.cssText = STYLE.statKey;
        k.textContent = key;
        const v = document.createElement('span');
        v.style.cssText = STYLE.statValue;
        v.textContent = value;
        row.append(k, v);
        this.defenseEl.appendChild(row);
      }
    }
  }

  // ── Spend ───────────────────────────────────────────────────────────────────

  /**
   * POST one attribute point, then re-render from the RESPONSE. No optimistic
   * local apply: the server record is the sheet once played, and a refusal
   * (shown verbatim) must leave nothing half-spent behind.
   */
  private async spend(entry: ServerCharacterEntry, stat: string): Promise<void> {
    const httpUrl = this.deps.getHttpUrl();
    if (!httpUrl) return;
    try {
      const response = await fetch(
        `${httpUrl}/auth/characters/${encodeURIComponent(entry.characterId)}/attributes`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ stat }),
        },
      );
      if (!response.headers.get('content-type')?.includes('application/json') || !response.ok) return;
      const body = await response.json() as { ok?: unknown; refused?: unknown; character?: unknown };
      if (body.ok !== true) {
        this.flashToast(typeof body.refused === 'string' ? body.refused : 'The server refused that spend.');
        return;
      }
      const updated = mapServerCharacterEntry(body.character);
      if (!updated) {
        this.flashToast('The server answered with an unusable character record.');
        return;
      }
      this.entries = this.entries.map((candidate) => (
        candidate.characterId === updated.characterId ? updated : candidate
      ));
      // Vitality may have moved: the sheet's stamina cap is whatever the spend
      // says it is now, not whatever the gate was seeded with at spawn.
      this.deps.getStaminaGate()?.setVitality(updated.profile.allocation.vitality);
      this.deps.notify?.(`+1 ${stat.toUpperCase()}`, 2);
      this.renderServerHalf();
      this.updateLive();
    } catch {
      // Offline mid-click. The panel keeps its state; the next open refetches.
    }
  }

  private flashToast(text: string): void {
    this.toast.textContent = text;
    this.toast.style.display = 'block';
    window.setTimeout(() => {
      this.toast.style.display = 'none';
    }, 4000);
  }

  // ── The 1 s live heart ─────────────────────────────────────────────────────

  private startHeartbeat(): void {
    if (this.refreshTimer !== null) return;
    this.refreshTimer = window.setInterval(() => {
      if (!this.open) return;
      this.updateLive();
    }, 1000);
  }

  private stopHeartbeat(): void {
    if (this.refreshTimer !== null) {
      window.clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
  }
}
