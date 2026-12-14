/**
 * SkillPanel — the in-game skill tree screen (T key).
 *
 * A compact branch-grouped list, not a visual graph: twelve nodes in four branches, each with
 * rank pips, cost, effect text, and a spend button (or the reason it is disabled). The server
 * is the authority — every spend is a POST, and the panel re-renders from the response.
 *
 * LIFECYCLE: constructed once by the UI bootstrap, toggled by key. Opens fetch the roster
 * (authoritative), so the panel never shows a stale balance. GAS modifiers apply on open and
 * after every spend, through the shared `modifiersForSpentSkills` — the same function the
 * server reasons about, so client and server agree on what the ranks do.
 *
 * OFFLINE: without an httpUrl the panel shows the tree read-only (costs and effects visible,
 * buttons disabled with "offline"). A panel that refuses to open offline hides information
 * the player already earned; a panel that lets you spend offline would desync.
 */

import {
  SKILL_NODES,
  SKILL_NODES_BY_ID,
  canSpendSkillPoint,
  modifiersForSpentSkills,
  xpThresholdForLevel,
  resolveEvolutionGraph,
  TIER_LEVELS,
  tierForLevel,
  tierForNode,
  tierLabel,
  type SkillNodeDef,
  type EvolutionGraph,
  type EvolutionNode,
  type EvolutionMilestone,
} from '@shared/contracts';
import type { AttributeModifier } from '../../2-systems/gameplay/systems/gas/CombatTypes';
import type { EntityAttributeStore } from '../../2-systems/gameplay/systems/gas/AttributeContainer';
import { isSkillTreeKey } from '../runtime/foundation/DebugKeyPredicates';
import { gameBus } from '@engine/1-kernel/core/public-api';
import {
  loadSelectedCharacterId,
  mapServerCharacterEntry as mapEntry,
  type ServerCharacterEntry,
} from '../../2-systems/gameplay/systems/frontier/FrontierContracts';
import { installSkillDebug, getProgression, listSkills } from '../../2-systems/gameplay/systems/progression';
import type { SkillProgress, MovementTechnique, SkillId, EvolutionNodeId } from '@shared/contracts';
import { linkForSkillId } from '@shared/contracts';

/** GAS attribute keys the tree is allowed to write. Anything else is dropped, not cast. */
const SKILL_WRITABLE_KEYS = new Set([
  'MaxHealth', 'MaxShield', 'LifeSteal',
  'MoveSpeed', 'CritChance', 'AttackSpeed',
  'DamageMultiplier', 'Armor', 'CritDamage',
  'MaxMana', 'ManaRegen', 'CooldownReduction',
]);

const BRANCH_LABEL: Record<SkillNodeDef['branch'], string> = {
  VIT: 'VITALITY — survive',
  AGI: 'AGILITY — strike',
  TEC: 'TECHNIQUE — destroy',
  FOC: 'FOCUS — sustain',
};

const BRANCH_ORDER: Array<SkillNodeDef['branch']> = ['VIT', 'AGI', 'TEC', 'FOC'];

export interface SkillPanelDeps {
  /** Base URL for the REST auth endpoints, or null when offline. */
  getHttpUrl: () => string | null;
  /** Local player id for GAS application. */
  getLocalPlayerId: () => string | null;
  /** GAS attribute store, or null before gameplay phase. */
  getAttributeStore: () => EntityAttributeStore | null;
  /** Subscribe to client events (level-ups). Returns an unsubscribe function. */
  onLevelUp: (callback: (event: {
    playerId: string; level: number; levelsGained: number; creditsEarned: number; skillCredits: number;
  }) => void) => () => void;
  /** Toast notifications (HUD), or null when no HUD is mounted. */
  notify?: (text: string, durationSeconds?: number) => void;
  /** True while the dev console is open — the K key must not toggle then. */
  isConsoleOpen?: () => boolean;
}

export class SkillPanel {
  private readonly root: HTMLDivElement;
  private readonly header: HTMLDivElement;
  private readonly body: HTMLDivElement;
  private readonly toast: HTMLDivElement;
  private open = false;
  private enabled = true;
  private entries: ServerCharacterEntry[] = [];
  private loading = false;
  private movementTechniques: MovementTechnique[] = [];
  /** When set, the panel shows this skill's per-tome tree instead of the character tree. */
  private openTomeSkillId: string | null = null;
  private readonly keyHandler: (event: KeyboardEvent) => void;
  private unsubscribeLevelUp: (() => void) | null = null;
  private unsubscribeTomeInspect: (() => void) | null = null;
  /** Latest published tome-instance summary per skill (rank/xp/upgrades/lock). */
  private readonly tomeInspectSummaries = new Map<string, {
    readonly instanceId: string;
    readonly tomeItemId: string;
    readonly rank: number;
    readonly xp: number;
    readonly unspentPoints: number;
    readonly upgrades: Record<string, number>;
    readonly ok: boolean;
    readonly reason: string | null;
  }>();
  private unsubscribeClickOutside: (() => void) | null = null;
  private readonly closeBtn: HTMLButtonElement;

  constructor(private readonly deps: SkillPanelDeps) {
    this.root = document.createElement('div');
    installSkillDebug();
    this.root.style.cssText = [
      'position:fixed', 'top:50%', 'left:50%', 'transform:translate(-50%,-50%)',
      'width:min(560px,92vw)', 'max-height:84vh', 'display:none',
      'flex-direction:column', 'background:rgba(10,8,6,0.96)',
      'border:1px solid #f2d06b', 'border-radius:6px', 'z-index:9200',
      'font-family:Georgia,serif', 'color:#c9b98f',
    ].join(';');

    this.header = document.createElement('div');
    this.header.style.cssText = 'padding:12px 16px;border-bottom:1px solid #4a3a20;font-size:14px;letter-spacing:2px;color:#fff3d0;display:flex;justify-content:space-between;align-items:center;';
    this.root.appendChild(this.header);

    this.closeBtn = document.createElement('button');
    this.closeBtn.type = 'button';
    this.closeBtn.textContent = '✕';
    this.closeBtn.style.cssText = 'background:transparent;color:#fff3d0;border:1px solid #f2d06b;border-radius:4px;cursor:pointer;font-size:14px;padding:2px 8px;line-height:1;';
    this.closeBtn.title = 'Close (T)';
    this.closeBtn.addEventListener('click', () => this.close());
    this.header.appendChild(this.closeBtn);

    this.toast = document.createElement('div');
    this.toast.style.cssText = 'display:none;margin:8px 16px 0;padding:8px 12px;background:#2a4a1a;border:1px solid #7ac74f;border-radius:4px;color:#d8f0c0;font-size:12px;';
    this.root.appendChild(this.toast);

    this.body = document.createElement('div');
    this.body.style.cssText = 'padding:12px 16px;overflow-y:auto;flex:1;min-height:0;display:flex;flex-direction:column;gap:14px;';
    this.root.appendChild(this.body);

    const hint = document.createElement('div');
    hint.style.cssText = 'padding:8px 16px;border-top:1px solid #4a3a20;font-size:10px;color:#6f6a5c;letter-spacing:1px;';
    hint.textContent = 'T — CLOSE · CLICK A NODE TO SPEND ONE SKILL CREDIT';
    this.root.appendChild(hint);

    const debugHint = document.createElement('div');
    debugHint.style.cssText = 'padding:6px 16px;border-top:1px solid #4a3a20;font-size:10px;color:#8a7a5c;letter-spacing:1px;';
    debugHint.textContent = 'DEBUG: open console → window.__skillDebug.grantXP(\'fireball\', 10000) etc.';
    this.root.appendChild(debugHint);

    document.body.appendChild(this.root);

    this.keyHandler = (event: KeyboardEvent) => {
      if (!this.enabled) return;
      if (this.deps.isConsoleOpen?.()) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      // T, not K: K unlocks the mouse cursor for debug clicking, so the skill tree would fight
      // the debugger for the same key.
      //
      // The key itself is the player's `skill_tree` BINDING, read through
      // `isSkillTreeKey` → the binding store. The engine's debug torch used to
      // own the same key, so one press fired both handlers — the tree opened
      // and the torch flipped, and no error said so. The torch took Shift+T
      // (a debug binding, not the player's to move); the tree took the store,
      // so a rebind moves the handler with the settings row and the touch
      // button instead of leaving all three disagreeing.
      if (isSkillTreeKey(event)) {
        event.preventDefault();
        this.toggle();
      } else if (event.key === 'Escape' && this.open) {
        this.close();
      }
    };
    document.addEventListener('keydown', this.keyHandler);
    this.unsubscribeLevelUp = this.deps.onLevelUp((event) => this.handleLevelUp(event));

    // Tome instance state, published by SpellTomeProgression whenever the
    // inventory opens a tome's tree. Stored per skill and rendered as the
    // state line atop the tome tree; a view arriving while that tree is
    // already open re-renders it, so first open is not one render behind.
    this.unsubscribeTomeInspect = gameBus.on('SPELL_TOME_INSPECT_VIEW', (view) => {
      this.tomeInspectSummaries.set(view.skillId, {
        instanceId: view.instanceId,
        tomeItemId: view.tomeItemId,
        rank: view.rank,
        xp: view.xp,
        unspentPoints: view.unspentPoints,
        upgrades: view.upgrades,
        ok: view.ok,
        reason: view.reason,
      });
      if (this.open && this.openTomeSkillId === view.skillId) {
        this.renderTomeTree(view.skillId);
      }
    });

    // Click-outside-to-close so the panel can always be dismissed even when the
    // close button is occluded by another UI layer.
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
      void this.openPanel();
    }
  }

  /** Open the panel showing this skill's per-tome tree (level-by-use progression). */
  openTome(skillId: string): void {
    this.openTomeSkillId = skillId;
    void this.openPanel();
  }

  /** Clear the tome-tree override so the next open shows the character tree. */
  clearTomeTree(): void {
    this.openTomeSkillId = null;
  }

  /** True when the panel is currently showing a per-tome tree. */
  get isTomeTree(): boolean {
    return this.openTomeSkillId !== null;
  }

  openPanel(): Promise<void> {
    return this.refresh();
  }

  close(): void {
    this.open = false;
    this.openTomeSkillId = null;
    this.root.style.display = 'none';
  }

  destroy(): void {
    document.removeEventListener('keydown', this.keyHandler);
    this.unsubscribeLevelUp?.();
    this.unsubscribeLevelUp = null;
    this.unsubscribeTomeInspect?.();
    this.unsubscribeTomeInspect = null;
    this.unsubscribeClickOutside?.();
    this.unsubscribeClickOutside = null;
    this.root.remove();
  }

  /** Re-fetch the roster and re-render. Public so level-ups can refresh an open panel. */
  async refresh(): Promise<void> {
    this.open = true;
    this.root.style.display = 'flex';
    this.loading = true;

    // Tome-tree mode: show local per-skill progression, no server fetch needed.
    if (this.openTomeSkillId !== null) {
      this.loading = false;
      this.renderTomeTree(this.openTomeSkillId);
      return;
    }

    this.renderLoading();
    const httpUrl = this.deps.getHttpUrl();
    if (!httpUrl) {
      this.loading = false;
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
        const entry = mapEntry(raw);
        return entry ? [entry] : [];
      }) : [];
    } catch {
      this.entries = [];
    } finally {
      this.loading = false;
    }
    this.applySkillsToGas();
    this.render();
    await this.loadMovementTechniques();
  }

  private selectedEntry(): ServerCharacterEntry | null {
    const selectedId = loadSelectedCharacterId();
    if (selectedId) {
      const named = this.entries.find((entry) => entry.characterId === selectedId);
      if (named) return named;
    }
    return this.entries[0] ?? null;
  }

  private handleLevelUp(event: {
    playerId: string; level: number; levelsGained: number; creditsEarned: number; skillCredits: number;
  }): void {
    const localId = this.deps.getLocalPlayerId();
    const mine = localId !== null && event.playerId === localId;
    const text = mine
      ? `LEVEL ${event.level} — +${event.creditsEarned} SKILL CREDIT${event.creditsEarned === 1 ? '' : 'S'} (PRESS T)`
      : `${event.playerId} REACHED LEVEL ${event.level}`;
    this.deps.notify?.(text, 4);
    if (mine) {
      this.flashToast(`LEVEL ${event.level} — ${event.skillCredits} credits to spend`);
    }
    if (this.open) {
      void this.refresh();
    }
  }

  private flashToast(text: string): void {
    this.toast.textContent = text;
    this.toast.style.display = 'block';
    window.setTimeout(() => {
      this.toast.style.display = 'none';
    }, 4000);
  }

  /**
   * Write the selected character's spent ranks into the local GAS container.
   *
   * Idempotent: `addModifiers` with a stable sourceId REPLACES the previous batch, so calling
   * this on every open/refresh/spend converges rather than stacking. Unknown attribute names
   * are dropped — a newer tree on an older client degrades instead of throwing.
   */
  private applySkillsToGas(): void {
    const store = this.deps.getAttributeStore();
    const localId = this.deps.getLocalPlayerId();
    if (!store || !localId) return;
    const entry = this.selectedEntry();
    const modifiers: AttributeModifier[] = [];
    if (entry) {
      for (const mod of modifiersForSpentSkills(entry.skills)) {
        if (!SKILL_WRITABLE_KEYS.has(mod.attribute)) continue;
        modifiers.push({ attribute: mod.attribute as AttributeModifier['attribute'], op: 'Add', value: mod.value });
      }
    }
    store.ensure(localId).addModifiers('skills', modifiers);
  }

  private async spend(entry: ServerCharacterEntry, nodeId: string): Promise<void> {
    const httpUrl = this.deps.getHttpUrl();
    if (!httpUrl) return;
    const node = SKILL_NODES_BY_ID.get(nodeId);
    if (!node) return;
    try {
      const response = await fetch(
        `${httpUrl}/auth/characters/${encodeURIComponent(entry.characterId)}/spend`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ nodeId }),
        },
      );
      if (!response.headers.get('content-type')?.includes('application/json') || !response.ok) return;
      const body = await response.json() as { ok?: unknown; refused?: unknown; character?: unknown };
      if (body.ok !== true) {
        this.flashToast(typeof body.refused === 'string' ? body.refused : 'The server refused that rank.');
        return;
      }
      const updated = mapEntry(body.character);
      if (updated) {
        this.entries = this.entries.map((candidate) => (
          candidate.characterId === updated.characterId ? updated : candidate
        ));
        this.applySkillsToGas();
        this.render();
        this.deps.notify?.(`${node.name} RANK ${updated.skills[nodeId] ?? 1}`, 2);

        // Broadcast the unlock to presentation systems so the socket-mounted
        // viewmodel can bind the newly unlocked tome/skill mesh in real time.
        // Layer 4 (UI) may not import layer 2 (systems), so the event bus is
        // the only cross-layer channel.
        gameBus.emit('SKILL_NODE_UNLOCKED', {
          skillId: node.id,
          nodeId: node.id,
          nodeName: node.name,
                socketId: socketIdForSkill(node.id) ?? '',
          timestamp: Date.now(),
        });
      }
    } catch {
      // Offline mid-click. The panel keeps its state; the next open refetches.
    }
  }

  private renderLoading(): void {
    this.header.textContent = 'SKILLS';
    this.body.innerHTML = '';
    const row = document.createElement('div');
    row.style.cssText = 'font-size:12px;color:#6f6a5c;';
    row.textContent = 'Reading the server…';
    this.body.appendChild(row);
  }

  private renderOffline(): void {
    this.header.textContent = 'SKILLS — OFFLINE';
    this.renderTree(null, 0, {}, true);
  }

  private render(): void {
    const entry = this.selectedEntry();
    if (!entry) {
      this.header.textContent = 'SKILLS — NO CHARACTER';
      this.body.innerHTML = '';
      const row = document.createElement('div');
      row.style.cssText = 'font-size:12px;color:#6f6a5c;line-height:1.6;';
      row.textContent = 'The server knows no character for this identity yet. Create one from the character screen first — skill credits are earned by levelling that character.';
      this.body.appendChild(row);
      return;
    }
    const nextThreshold = entry.level >= 100 ? null : xpThresholdForLevel(entry.level + 1);
    this.header.textContent =
      `SKILLS — ${entry.profile.name.toUpperCase()} · LV ${entry.level} · ${entry.skillCredits} CREDIT${entry.skillCredits === 1 ? '' : 'S'}`;
    this.renderTree(entry, entry.level, entry.skills, false, entry.exp, nextThreshold);
    this.renderActiveSkills();
    this.renderMovementTechniques();
  }

  private renderTree(
    entry: ServerCharacterEntry | null,
    level: number,
    spent: Record<string, number>,
    offline: boolean,
    exp?: number,
    nextThreshold?: number | null,
  ): void {
    this.body.innerHTML = '';
    if (typeof exp === 'number' && typeof nextThreshold === 'number') {
      const bar = document.createElement('div');
      bar.style.cssText = 'font-size:11px;color:#9c8f74;letter-spacing:1px;';
      bar.textContent = `XP ${exp} / ${nextThreshold} FOR LEVEL ${level + 1}`;
      this.body.appendChild(bar);
    }
    for (const branch of BRANCH_ORDER) {
      const section = document.createElement('div');
      const title = document.createElement('div');
      title.style.cssText = 'font-size:11px;letter-spacing:2px;color:#f2d06b;margin-bottom:6px;';
      title.textContent = BRANCH_LABEL[branch];
      section.appendChild(title);
      for (const node of SKILL_NODES.filter((candidate) => candidate.branch === branch)) {
        section.appendChild(this.renderNode(node, entry, level, spent, offline));
      }
      this.body.appendChild(section);
    }
  }

  private renderActiveSkills(): void {
    const section = document.createElement('div');
    section.style.cssText = 'margin-top:14px;padding-top:10px;border-top:1px solid #4a3a20;';

    const title = document.createElement('div');
    title.style.cssText = 'font-size:11px;letter-spacing:2px;color:#f2d06b;margin-bottom:6px;';
    title.textContent = 'ACTIVE SKILLS — build layer (T key opens this panel)';
    section.appendChild(title);

    const progressList = document.createElement('div');
    progressList.style.cssText = 'display:flex;flex-direction:column;gap:8px;';
    section.appendChild(progressList);

    const allProgress = listSkills();
    if (allProgress.length === 0) {
      const empty = document.createElement('div');
      empty.style.cssText = 'font-size:11px;color:#6f6a5c;';
      empty.textContent = 'No active-skill progress yet. Use window.__skillDebug.grantXP(\'fireball\', 10000) in the console.';
      progressList.appendChild(empty);
    } else {
      for (const p of allProgress) {
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;align-items:center;gap:10px;padding:6px 8px;border:1px solid #4a3a20;border-radius:4px;background:rgba(255,255,255,0.02);';
        const name = document.createElement('div');
        name.style.cssText = 'font-size:11px;color:#fff3d0;min-width:120px;';
        name.textContent = `${p.skillId} — Lvl ${p.level} · XP ${p.experience} · Mastery ${p.mastery} · Points ${p.allocatedPoints}`;
        row.appendChild(name);
        const mods = document.createElement('div');
        mods.style.cssText = 'font-size:10px;color:#9c8f74;flex:1;';
        mods.textContent = `Selected: ${p.selectedModifierIds.join(', ') || '—'} · Unlocked: ${p.unlockedEvolutionIds.join(', ') || '—'}`;
        row.appendChild(mods);
        progressList.appendChild(row);
      }
    }

    this.body.appendChild(section);
  }

  private renderNode(
    node: SkillNodeDef,
    entry: ServerCharacterEntry | null,
    level: number,
    spent: Record<string, number>,
    offline: boolean,
  ): HTMLDivElement {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:10px;padding:7px 8px;border:1px solid #4a3a20;border-radius:4px;margin-bottom:5px;background:rgba(255,255,255,0.02);';

    const ranks = spent[node.id] ?? 0;
    const pips = document.createElement('div');
    pips.style.cssText = 'font-size:11px;color:#f2d06b;min-width:52px;letter-spacing:2px;';
    pips.textContent = '●'.repeat(ranks) + '○'.repeat(Math.max(0, node.maxRanks - ranks));
    row.appendChild(pips);

    const info = document.createElement('div');
    info.style.cssText = 'flex:1;min-width:0;';
    const name = document.createElement('div');
    name.style.cssText = 'font-size:12px;color:#fff3d0;';
    name.textContent = `${node.name} — ${node.costPerRank} credit${node.costPerRank === 1 ? '' : 's'}/rank`;
    info.appendChild(name);
    const desc = document.createElement('div');
    desc.style.cssText = 'font-size:10px;color:#9c8f74;line-height:1.5;';
    desc.textContent = node.description;
    info.appendChild(desc);
    row.appendChild(info);

    const button = document.createElement('button');
    button.type = 'button';
    if (!entry || offline) {
      button.textContent = '—';
      button.disabled = true;
      button.title = offline ? 'Offline — reconnect to spend' : 'No character selected';
      button.style.cssText = 'padding:6px 12px;background:transparent;color:#6f6a5c;border:1px solid #4a3a20;border-radius:4px;font-size:11px;';
    } else {
      const credits = entry.skillCredits;
      const reason = canSpendSkillPoint(node, ranks, level, credits, spent);
      if (reason === null) {
        button.textContent = '+ RANK';
        button.style.cssText = 'padding:6px 12px;background:#7a5a25;color:#fff3d0;border:1px solid #f2d06b;border-radius:4px;cursor:pointer;font-size:11px;';
        button.addEventListener('click', () => void this.spend(entry, node.id));
      } else {
        button.textContent = ranks >= node.maxRanks ? 'MAX' : '+ RANK';
        button.disabled = true;
        button.title = reason;
        button.style.cssText = 'padding:6px 12px;background:transparent;color:#6f6a5c;border:1px solid #4a3a20;border-radius:4px;font-size:11px;cursor:not-allowed;';
      }
    }
    row.appendChild(button);
    return row;
  }

  private renderMovementTechniques(): void {
    const section = document.createElement('div');
    section.style.cssText = 'margin-top:14px;padding-top:10px;border-top:1px solid #4a3a20;';

    const title = document.createElement('div');
    title.style.cssText = 'font-size:11px;letter-spacing:2px;color:#f2d06b;margin-bottom:6px;';
    title.textContent = 'MOVEMENT TECHNIQUES — server-authoritative catalogue';
    section.appendChild(title);

    const list = document.createElement('div');
    list.style.cssText = 'display:flex;flex-direction:column;gap:8px;';
    section.appendChild(list);

    if (this.movementTechniques.length === 0) {
      const empty = document.createElement('div');
      empty.style.cssText = 'font-size:11px;color:#6f6a5c;';
      empty.textContent = 'No movement techniques loaded from server.';
      list.appendChild(empty);
    } else {
      for (const t of this.movementTechniques) {
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;align-items:center;gap:10px;padding:6px 8px;border:1px solid #4a3a20;border-radius:4px;background:rgba(255,255,255,0.02);';
        const name = document.createElement('div');
        name.style.cssText = 'font-size:11px;color:#fff3d0;min-width:140px;';
        name.textContent = `${t.name}`;
        row.appendChild(name);
        const desc = document.createElement('div');
        desc.style.cssText = 'font-size:10px;color:#9c8f74;flex:1;';
        const parts: string[] = [];
        if (t.maxJumps !== undefined) parts.push(`max jumps: ${t.maxJumps}`);
        if (t.airwalkEnabled) parts.push('airwalk: yes');
        if (t.airDashForce !== undefined) parts.push(`air dash: ${t.airDashForce}`);
        if (t.airPushForce !== undefined) parts.push(`air push: ${t.airPushForce}`);
        desc.textContent = parts.length > 0 ? parts.join(' · ') : 'passive';
        row.appendChild(desc);
        list.appendChild(row);
      }
    }

    this.body.appendChild(section);
  }

  /** Render the per-tome tree for `skillId`: level/XP from local progression,
   * evolution nodes from the shared graph, and per-level milestones.
   *
   * Diablo II-style tiered DAG layout: six horizontal tier rows (skill levels
   * 1/6/12/18/24/30), square node frames with investment counters, SVG
   * connector lines showing unlock dependencies, and hover inspection
   * tooltips. Exclusive groups are single-choice — picking one node in a
   * group locks the others (enforced by `progression.unlockNode`).
   */
  private renderTomeTree(skillId: string): void {
    const progression = getProgression();
    const progress = progression.get(skillId as SkillId);
    const graph = resolveEvolutionGraph(skillId as SkillId);

    this.body.innerHTML = '';
    this.header.textContent = `TOME SKILL — ${skillId.toUpperCase()}`;

    // Progress bar.
    const prog = document.createElement('div');
    prog.style.cssText = 'padding:8px 16px;border-bottom:1px solid #4a3a20;display:flex;flex-direction:column;gap:6px;';
    const title = document.createElement('div');
    title.style.cssText = 'font-size:13px;color:#f2d06b;font-weight:bold;letter-spacing:1px;';
    title.textContent = skillId;
    prog.appendChild(title);
    const stats = document.createElement('div');
    stats.style.cssText = 'font-size:11px;color:#c9b98f;display:flex;gap:24px;';
    stats.textContent = `Level ${progress?.level ?? 1}  ·  XP ${progress?.experience ?? 0}  ·  Mastery ${progress?.mastery ?? 0}  ·  Points ${progress?.allocatedPoints ?? 0}`;
    prog.appendChild(stats);
    this.body.appendChild(prog);

    // Tome instance state — rank/xp/upgrades carried by the held book, plus
    // the lock reason when its requirements are unmet. Published by the tome
    // bridge on open; absent views render nothing (the generic tree above is
    // still the skill's own progression, a separate axis).
    const tomeView = this.tomeInspectSummaries.get(skillId);
    if (tomeView) {
      const tomeStats = document.createElement('div');
      tomeStats.style.cssText = 'padding:6px 16px;border-bottom:1px solid #4a3a20;font-size:11px;color:#c9b98f;';
      if (tomeView.ok) {
        const upgradeText = Object.entries(tomeView.upgrades)
          .filter(([, points]) => points > 0)
          .map(([axis, points]) => `${axis} ${points}`)
          .join(' · ');
        tomeStats.textContent =
          `Tome rank ${tomeView.rank} · XP ${tomeView.xp} · Points ${tomeView.unspentPoints}` +
          (upgradeText ? ` · ${upgradeText}` : '');
      } else {
        tomeStats.textContent = `Locked — ${tomeView.reason ?? 'tome requirements not met'}`;
      }
      this.body.appendChild(tomeStats);

      // Upgrade purchases: one row per node on the tome's link. A row is
      // enabled only when the purchase is actually legal (points banked,
      // tome-rank gate met, node not maxed) — that enablement is affordance,
      // not authority: PlayController forwards the intent and the server's
      // ServerTomeService re-validates everything against the stored
      // instance before spending a point.
      const link = linkForSkillId(skillId);
      if (link) {
        const rows = document.createElement('div');
        rows.style.cssText = 'padding:6px 16px;border-bottom:1px solid #4a3a20;';
        for (const node of link.upgradeNodes) {
          const purchased = tomeView.upgrades[node.id] ?? 0;
          const blockedReason = tomeView.unspentPoints < 1
            ? 'no points'
            : tomeView.rank < node.requiredRank
              ? `rank ${node.requiredRank}`
              : purchased >= node.maxRanks
                ? 'maxed'
                : null;
          const row = document.createElement('div');
          row.style.cssText = 'display:flex;align-items:center;gap:8px;padding:3px 0;font-size:11px;color:#c9b98f;';
          const label = document.createElement('span');
          label.style.cssText = 'min-width:170px;';
          label.textContent = `${node.label} ${purchased}/${node.maxRanks}`;
          const buy = document.createElement('button');
          buy.type = 'button';
          buy.textContent = blockedReason ?? 'Upgrade';
          buy.disabled = blockedReason !== null;
          buy.style.cssText = 'background:#4a3a20;color:#f2d06b;border:1px solid #8a6a30;padding:2px 8px;font-size:11px;cursor:pointer;';
          if (!buy.disabled) {
            buy.addEventListener('click', () => {
              gameBus.emit('SPELL_TOME_UPGRADE_REQUESTED', {
                skillId,
                instanceId: tomeView.instanceId,
                axis: node.id,
              });
            });
          }
          row.appendChild(label);
          row.appendChild(buy);
          rows.appendChild(row);
        }
        this.body.appendChild(rows);
      }
    }

    // Milestones (passive per-level bonuses).
    if (graph?.milestones.length) {
      const msSection = document.createElement('div');
      msSection.style.cssText = 'margin-top:14px;padding-top:10px;border-top:1px solid #4a3a20;';
      const msTitle = document.createElement('div');
      msTitle.style.cssText = 'font-size:11px;letter-spacing:2px;color:#f2d06b;margin-bottom:6px;';
      msTitle.textContent = 'MILESTONES — passive per-level bonuses';
      msSection.appendChild(msTitle);
      for (const m of graph.milestones) {
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;align-items:center;gap:10px;padding:6px 8px;border:1px solid #4a3a20;border-radius:4px;background:rgba(255,255,255,0.02);';
        const lvl = document.createElement('div');
        lvl.style.cssText = 'font-size:10px;color:#9c8f74;min-width:40px;';
        lvl.textContent = `Lv ${m.level}`;
        const mods = document.createElement('div');
        mods.style.cssText = 'font-size:10px;color:#c9b98f;flex:1;';
        mods.textContent = m.modifiers.map((mod) => {
          if (mod.type === 'damage-multiplier') return `dmg ×${mod.value}`;
          if (mod.type === 'cooldown-multiplier') return `cd ×${mod.value}`;
          if (mod.type === 'cast-time-multiplier') return `cast ×${mod.value}`;
          if (mod.type === 'projectile-speed-multiplier') return `spd ×${mod.value}`;
          if (mod.type === 'cast-while-moving') return 'cast while moving';
          return mod.type;
        }).join(' · ');
        row.appendChild(lvl);
        row.appendChild(mods);
        const unlocked = progress ? progress.level >= m.level : false;
        if (!unlocked) {
          row.style.opacity = '0.5';
          const lock = document.createElement('div');
          lock.style.cssText = 'font-size:10px;color:#6f6a5c;';
          lock.textContent = 'locked';
          row.appendChild(lock);
        }
        msSection.appendChild(row);
      }
      this.body.appendChild(msSection);
    }

    // ── Diablo II-style tiered DAG ──
    if (graph?.nodes.length) {
      const nodeSection = document.createElement('div');
      nodeSection.style.cssText = 'margin-top:14px;padding-top:10px;border-top:1px solid #4a3a20;';
      const nodeTitle = document.createElement('div');
      nodeTitle.style.cssText = 'font-size:11px;letter-spacing:2px;color:#f2d06b;margin-bottom:10px;';
      nodeTitle.textContent = 'EVOLUTION NODES — tiered DAG (spend skill points to unlock)';
      nodeSection.appendChild(nodeTitle);

      const canvas = document.createElement('div');
      const canvasWidth = 760;
      const canvasHeight = 400;
      canvas.style.cssText = [
        'position:relative',
        `width:${canvasWidth}px`,
        `height:${canvasHeight}px`,
        'margin:0 auto',
        'overflow:visible',
      ].join(';');

      // SVG connector lines (drawn behind nodes).
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.style.cssText = 'position:absolute;top:0;left:0;width:100%;height:100%;pointer-events:none;';
      svg.setAttribute('width', String(canvasWidth));
      svg.setAttribute('height', String(canvasHeight));
      canvas.appendChild(svg);

      const unlockedIds = new Set(progress?.unlockedEvolutionIds ?? []);
      const tierCount = TIER_LEVELS.length;
      const tierHeight = canvasHeight / tierCount;
      const nodeSize = 56;

      // Pass 1: compute positions (tier row + horizontal spread within tier).
      const tierNodes = new Map<number, Array<{ id: string; tier: number }>>();
      for (const node of graph.nodes) {
        const tier = tierForNode(node);
        const arr = tierNodes.get(tier) ?? [];
        arr.push({ id: node.id, tier });
        tierNodes.set(tier, arr);
      }

      const positions = new Map<string, { x: number; y: number }>();
      for (const [tier, nodes] of tierNodes) {
        const spread = nodes.length > 1 ? (nodes.length - 1) * 72 : 0;
        const startX = (canvasWidth - spread) / 2;
        for (let i = 0; i < nodes.length; i++) {
          positions.set(nodes[i]!.id, {
            x: startX + i * 72,
            y: tier * tierHeight + tierHeight / 2,
          });
        }
      }

      // Pass 2: draw connector lines (prereq → node).
      for (const node of graph.nodes) {
        const pos = positions.get(node.id)!;
        for (const prereqId of node.prerequisites) {
          const prereqPos = positions.get(prereqId);
          if (!prereqPos) continue;
          const prereqUnlocked = unlockedIds.has(prereqId);
          const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
          line.setAttribute('x1', String(prereqPos.x + nodeSize / 2));
          line.setAttribute('y1', String(prereqPos.y));
          line.setAttribute('x2', String(pos.x + nodeSize / 2));
          line.setAttribute('y2', String(pos.y));
          line.setAttribute('stroke', prereqUnlocked ? '#f2d06b' : '#4a3a20');
          line.setAttribute('stroke-width', prereqUnlocked ? '2.5' : '1');
          line.setAttribute('stroke-opacity', prereqUnlocked ? '0.9' : '0.35');
          svg.appendChild(line);
        }
      }

      // Pass 3: draw nodes.
      const unlockedIdsForRender = unlockedIds;
      for (const node of graph.nodes) {
        const pos = positions.get(node.id)!;
        const unlocked = unlockedIdsForRender.has(node.id);
        const levelOk = progress ? progress.level >= node.requiredSkillLevel : false;
        const masteryOk = progress ? progress.mastery >= node.requiredMastery : false;
        const prereqsMet = node.prerequisites.every((pid) => unlockedIdsForRender.has(pid));
        const canUnlock = levelOk && masteryOk && prereqsMet && (progress?.allocatedPoints ?? 0) > 0 && !unlocked;

        const nodeEl = document.createElement('div');
        nodeEl.style.cssText = [
          'position:absolute',
          `left:${Math.round(pos.x - nodeSize / 2)}px`,
          `top:${Math.round(pos.y - nodeSize / 2)}px`,
          `width:${nodeSize}px`,
          `height:${nodeSize}px`,
          'border:2px solid',
          unlocked ? '#f2d06b' : canUnlock ? '#7ac74f' : '#4a3a20',
          'border-radius:4px',
          'background:' +
            (unlocked
              ? 'rgba(242,208,107,0.18)'
              : canUnlock
              ? 'rgba(122,199,79,0.12)'
              : 'rgba(74,58,32,0.45)'),
          'display:flex',
          'flex-direction:column',
          'align-items:center',
          'justify-content:center',
          'font-size:8px',
          'color:' + (unlocked ? '#fff3d0' : canUnlock ? '#d8f0c0' : '#9c8f74'),
          'cursor:' + (canUnlock ? 'pointer' : 'default'),
          'user-select:none',
          'text-align:center',
        ].join(';');

        // Investment counter (binary unlock: 0/1 or 1/1).
        const counter = document.createElement('div');
        counter.style.cssText = 'font-size:11px;font-weight:bold;line-height:1;';
        counter.textContent = `${unlocked ? 1 : 0}/1`;
        nodeEl.appendChild(counter);

        // Short label.
        const label = document.createElement('div');
        label.style.cssText =
          'font-size:7px;line-height:1.1;margin-top:3px;width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-transform:uppercase;letter-spacing:0.5px;';
        label.textContent = (node.id).toString().replace(/_/g, ' ');
        nodeEl.appendChild(label);

        // Hover inspection tooltip.
        const tooltip = document.createElement('div');
        tooltip.style.cssText = [
          'position:absolute',
          'visibility:hidden',
          'pointer-events:none',
          'padding:10px 12px',
          'background:rgba(10,8,6,0.97)',
          'border:1px solid #f2d06b',
          'border-radius:6px',
          'font-size:11px',
          'color:#c9b98f',
          'z-index:9600',
          'max-width:280px',
          'white-space:pre-wrap',
          'line-height:1.4',
        ].join(';');
        const modNames = node.modifierIds.map((m) => {
          if (m === 'cast-time-multiplier') return 'Cast time ×0.8';
          if (m === 'damage-multiplier') return 'Damage ×1.2';
          if (m === 'cooldown-multiplier') return 'Cooldown ×0.8';
          if (m === 'projectile-speed-multiplier') return 'Projectile speed ×1.3';
          if (m === 'cast-while-moving') return 'Cast while moving';
          if (m === 'area-radius-multiplier') return 'Area radius ×1.3';
          if (m === 'persistent-casting') return 'Persistent casting';
          if (m === 'echo-cast') return 'Echo cast';
          if (m === 'homing') return 'Homing projectiles';
          if (m === 'explosive-fireball') return 'Explosive impact';
          if (m === 'root-field') return 'Root field on impact';
          if (m === 'soul-seeker') return 'Soul-seeking projectiles';
          if (m === 'persistent-fire-zone') return 'Persistent fire zone';
          if (m === 'multicast') return 'Multicast projectiles';
          return m.replace(/-/g, ' ');
        }).join('\n');
        tooltip.textContent = `${(node.id).toString().replace(/_/g, ' ')}\nRequired: Lv ${node.requiredSkillLevel} · Mastery ${node.requiredMastery}\n${node.prerequisites.length > 0 ? 'Prereqs: ' + node.prerequisites.join(', ') : 'Root node'}\n${modNames}`;
        nodeEl.appendChild(tooltip);

        nodeEl.addEventListener('mouseenter', () => {
          const rect = nodeEl.getBoundingClientRect();
          tooltip.style.left = `${rect.right + 10}px`;
          tooltip.style.top = `${rect.top}px`;
          tooltip.style.visibility = 'visible';
        });
        nodeEl.addEventListener('mouseleave', () => {
          tooltip.style.visibility = 'hidden';
        });

        if (canUnlock && !unlocked) {
          nodeEl.addEventListener('click', () => {
            const err = progression.unlockNode(skillId as SkillId, node.id as EvolutionNodeId, graph.nodes);
            if (!err) {
              this.renderTomeTree(skillId);
              // Broadcast the evolution-node unlock so the socket-mounted
              // viewmodel can bind the tome mesh in real time.
              gameBus.emit('SKILL_NODE_UNLOCKED', {
                skillId: skillId as string,
                nodeId: node.id,
                nodeName: node.id.replace(/_/g, ' '),
          socketId: socketIdForSkill(node.id) ?? '',
                timestamp: Date.now(),
              });
            }
          });
        }

        canvas.appendChild(nodeEl);
      }

      // Tier row labels on the left edge.
      for (let t = 0; t < tierCount; t++) {
        const tierLabelEl = document.createElement('div');
        tierLabelEl.style.cssText = [
          'position:absolute',
          'left:6px',
          `top:${Math.round(t * tierHeight + tierHeight / 2 - 7)}px`,
          'width:34px',
          'text-align:right',
          'font-size:9px',
          'color:#9c8f74',
          'letter-spacing:1px',
          'font-weight:bold',
          'text-transform:uppercase',
        ].join(';');
        tierLabelEl.textContent = tierLabel(t);
        canvas.appendChild(tierLabelEl);
      }

      nodeSection.appendChild(canvas);
      this.body.appendChild(nodeSection);
    }

    const hint = document.createElement('div');
    hint.style.cssText = 'padding:8px 16px;border-top:1px solid #4a3a20;font-size:10px;color:#6f6a5c;letter-spacing:1px;';
    hint.textContent = 'Cast this skill to gain XP and level it · ESC to close';
    this.body.appendChild(hint);
  }

  /** Loads the authoritative movement-technique catalogue from the server. */
  private async loadMovementTechniques(): Promise<void> {
    const httpUrl = this.deps.getHttpUrl();
    if (!httpUrl) return;
    try {
      const response = await fetch(`${httpUrl}/movement/techniques`, {
        method: 'GET',
        credentials: 'include',
      });
      if (!response.headers.get('content-type')?.includes('application/json') || !response.ok) return;
      const body = await response.json() as { techniques?: unknown };
      if (Array.isArray(body.techniques)) {
        this.movementTechniques = body.techniques as MovementTechnique[];
      }
    } catch {
      // Silent — techniques are decorative, not required to play.
    }
  }
}

/**
 * Map a skill ID to the socket its visual should mount on.
 *
 * Tome / spell skills mount on `socket_tome`. Non-tome skills (passive
 * branches like VIT / AGI) return null — they have no visual attachment.
 *
 * Stance resolution happens in WeaponPresentationSystem: if a 1H weapon is
 * already on `socket_hand_r`, the tome moves to `socket_hand_l`
 * (Battle-Mage dual stance). If no weapon is equipped, the tome takes
 * `socket_hand_r` directly. A 2H weapon stows its offhand first.
 */
function socketIdForSkill(nodeId: string): string | null {
  const NODE_PREFIX_TO_SKILL: Record<string, string> = {
    'fb_': 'fireball',
    'fn_': 'frost-nova',
    'ps_': 'poison-seed',
    'st_': 'storm',
    'sc_': 'shadow-clone',
    'lb_': 'laser-bolt',
    'rg_': 'root-grasp',
    'ss_': 'snowstorm',
    'sw_': 'spirit-walk',
    'co_': 'curse-of-one',
    'bm_': 'blood-mage',
    'aa_': 'arcane-archer',
    'nm_': 'necromancer',
    'pd_': 'paladin',
    'br_': 'berserker',
    'dr_': 'druid',
    'il_': 'illusionist',
    'tm_': 'technomancer',
  };
  const prefix = nodeId.slice(0, 3);
  const skillId = NODE_PREFIX_TO_SKILL[prefix];
  if (!skillId) return null;
  return 'socket_tome';
}
