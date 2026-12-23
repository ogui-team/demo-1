/**
 * AureliaQuestLog — a WoW-style quest tracker: a HUD button that opens a panel.
 *
 * THIS RENDERS SERVER STATE. IT COMPUTES NOTHING.
 * ---------------------------------------------
 * Every `state`, every `current` counter and every "can I take this" judgement
 * arrives on `QUEST_STATE` from the server, which owns the chain gating, the
 * daily rollover and the payout. This file's only decisions are cosmetic: which
 * row reads `locked`, and whether a button says "Accept" or "Turn in".
 *
 * That constraint is the whole design. The client used to own a second copy of
 * these rules in `QuestSystem`, and two copies of a progression rule disagree
 * eventually — most visibly as two players in one session seeing different quest
 * logs. So the buttons here SEND intents and wait; there is no optimistic local
 * state, no "assume it worked", and no reward shown before the server says so.
 *
 * WHY `textContent` AND NEVER `innerHTML`
 * --------------------------------------
 * Quest titles and summaries are authored content, but they arrive over the wire
 * and this panel has no way to prove they are not tampered with. `textContent`
 * makes that class of problem impossible rather than unlikely. Same reason the
 * scoreboard and `HUDSystem` avoid interpolating network strings into markup.
 *
 * THE `J` KEY
 * -----------
 * World of Warcraft's quest log is `L`, but `L` is free here and `J` is the
 * convention players arrive with for "Journal". Bound through a window listener
 * in the CAPTURE phase rather than through `InputRouter`, following
 * `FrontierLootPanel`: the panel has `pointer-events: none` on its backdrop and
 * no focus, so a keydown aimed at the canvas would never reach a bubble-phase
 * listener on it. Capture puts this ahead of the canvas and window listeners the
 * input stack installs, which is what stops one `J` press from also swapping a
 * hotbar slot.
 *
 * ESCAPE CLOSES, AND THAT IS HANDLED HERE — unlike the worldmap overlay and the
 * vendor panel, both of which advertise a key they never listen for.
 */

import type { QuestState, QuestView } from '@shared/contracts';

/**
 * z-index 8500, the slot `AureliaWorldMapOverlay` uses.
 *
 * Above gameplay HUD (7900) so the panel is readable over the compass, minimap and
 * gold readout; below the menu layer (9000) and the character gate (13000), so a
 * modal that needs answering is never hidden behind a quest list.
 */
const Z_INDEX = '8500';

/** The tracker button. Sits with the other Frontier HUD chrome at 7900. */
const Z_INDEX_BUTTON = '7900';

const STYLE = {
  /**
   * The tracker button. Small, bottom-left, out of the way of the hotbar.
   * Above the health/orb panel: that panel grew an orb dock (~90px tall from
   * its 18px gutter), so at the old `bottom:96px` the button (z7900) sat
   * ON TOP of the HUD health panel (root z1000) and covered the orbs.
   */
  button: [
    'position:fixed',
    'left:18px',
    'bottom:132px',
    'display:flex',
    'align-items:center',
    'gap:8px',
    'padding:7px 12px',
    'background:rgba(14,13,11,0.82)',
    'border:1px solid #8a6a32',
    'color:#f2d06b',
    'font-family:Georgia,serif',
    'font-size:13px',
    'letter-spacing:1px',
    'cursor:pointer',
    'z-index:' + Z_INDEX_BUTTON,
    'user-select:none',
    // Explicit `auto`. The other Frontier HUDs mount to `document.body` rather
    // than into `#editor-ui-container`, so nothing above them turns pointer
    // events on for us — and a tracker the player cannot click is not a tracker.
    'pointer-events:auto',
  ].join(';'),
  /** The open panel. */
  panel: [
    'position:fixed',
    'left:50%',
    'top:50%',
    'transform:translate(-50%,-50%)',
    'width:min(680px,92vw)',
    'max-height:80vh',
    'overflow:auto',
    'background:rgba(14,13,11,0.96)',
    'border:2px solid #8a6a32',
    'color:#efe4c8',
    'z-index:' + Z_INDEX,
    'font-family:Georgia,serif',
    'padding:18px 20px',
    'box-shadow:0 18px 60px rgba(0,0,0,0.7)',
    'pointer-events:auto',
  ].join(';'),
  h2: 'margin:0 0 2px;font-size:20px;color:#f2d06b;',
  sub: 'margin:0 0 14px;font-size:12px;color:#a99c80;',
  row: [
    'display:grid',
    'grid-template-columns:1fr auto',
    'gap:12px',
    'align-items:start',
    'padding:9px 10px',
    'margin-bottom:6px',
    'background:rgba(255,255,255,0.04)',
    'border-left:3px solid #4a3a20',
  ].join(';'),
  title: 'font-size:14px;color:#f2e6c8;',
  summary: 'font-size:11px;color:#9d9683;margin-top:2px;',
  objective: 'font-size:12px;color:#b9a877;margin-top:3px;',
  /**
   * The Accept / Turn in button inside a row.
   *
   * Named `action` rather than reusing the tracker's own `button`, because two
   * elements with the same key in one style object silently collapse to the last
   * one — and the tracker button would then have been restyled as a row action.
   */
  action: [
    'padding:5px 12px',
    'background:#5c4322',
    'color:#f2e6c8',
    'border:1px solid #8a6a32',
    'cursor:pointer',
    'font-family:Georgia,serif',
    'font-size:12px',
    'white-space:nowrap',
  ].join(';'),
  actionDisabled: 'opacity:0.35;cursor:not-allowed;',
  note: 'font-size:12px;color:#b9a877;min-height:16px;margin-top:10px;',
} as const;

/**
 * Colour per state, as a left rule on the row.
 *
 * `locked` is dim rather than hidden. Hiding it would make a locked rung look
 * absent, and the player would not learn that the ladder continues — a quest log
 * that only shows what you can do is a list, not a log.
 */
const STATE_COLOR: Record<QuestState, string> = {
  available: '#8fb5c8',
  active: '#f2d06b',
  ready: '#8fbf8f',
  claimed: '#6b7a5c',
  locked: '#4a4a44',
};

const STATE_LABEL: Record<QuestState, string> = {
  available: 'Available',
  active: 'Active',
  ready: 'Ready',
  claimed: 'Done',
  locked: 'Locked',
};

/**
 * The order rows appear in.
 *
 * Ready first, then active, then available, then claimed, then locked. NOT
 * registration order: a log sorted by the server's quest table buries the one
 * quest that is finished-but-unclaimed under four rows of a ladder nobody is on.
 */
const STATE_ORDER: QuestState[] = ['ready', 'active', 'available', 'claimed', 'locked'];

/** What the panel needs from the outside world. Injected, so it stays testable. */
export interface AureliaQuestLogPorts {
  /** Send an accept intent. The server answers with state or a refusal. */
  acceptQuest: (questId: string) => void;
  /** Send a turn-in intent. The server pays the reward. */
  claimQuest: (questId: string) => void;
  /** Are we connected and in a session? Gates the whole panel. */
  isSessionActive: () => boolean;
}

export class AureliaQuestLog {
  private root: HTMLDivElement | null = null;
  private buttonEl: HTMLButtonElement | null = null;
  private quests: readonly QuestView[] = [];
  private millisUntilDailyReset = 0;
  private open = false;
  private active = false;
  // Defaults to visible: `setActive`/`applyServerState` create the button via
  // ensureButton(), and nothing calls setVisible yet — a false default would
  // hide the tracker forever (constructed is not shown).
  private visible = true;
  private disposed = false;
  private noteText = '';
  private noteColor = '#b9a877';

  private readonly disposers: Array<() => void> = [];

  constructor(private readonly ports: AureliaQuestLogPorts) {
    // Window, CAPTURE phase — see the file header. `stopImmediatePropagation`
    // only keeps a single `J` from also being a hotbar swap if this runs first.
    const onKeyDown = (event: KeyboardEvent) => {
      if (!this.active || this.disposed) return;
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      const key = event.key.toLowerCase();

      if (key === 'j') {
        event.preventDefault();
        event.stopImmediatePropagation();
        this.toggle();
        return;
      }
      // Escape closes ONLY when open. An always-on Escape handler would steal
      // the key from the pointer-lock release in `PlayController`, which is the
      // one thing a player presses Escape for.
      if (key === 'escape' && this.open) {
        event.preventDefault();
        event.stopImmediatePropagation();
        this.setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    this.disposers.push(() => {
      window.removeEventListener('keydown', onKeyDown, true);
    });
  }

  /**
   * Mode scope, set by the director.
   *
   * The panel exists for the whole page lifetime but only earns its DOM while the
   * frontier is live — a tracker that says "no quests" in every other mode is a
   * permanent lie on screen.
   */
  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    if (!active) {
      this.setOpen(false);
      this.quests = [];
      this.millisUntilDailyReset = 0;
      this.buttonEl?.remove();
      this.buttonEl = null;
      return;
    }
    this.ensureButton();
  }

  /** Show or hide the tracker button in the viewport without tearing it down. */
  setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    if (this.buttonEl) this.buttonEl.style.display = visible ? 'flex' : 'none';
  }

  isOpen(): boolean {
    return this.open;
  }

  /**
   * Open or close the panel.
   *
   * @returns the new open state, so the caller can `preventDefault` only when it
   *   actually changed. A handler that always reports "changed" would suppress a
   *   key the panel ignored — `J` in the editor, say.
   */
  toggle(): boolean {
    if (this.disposed || !this.active) return false;
    this.setOpen(!this.open);
    return this.open;
  }

  private setOpen(open: boolean): void {
    if (this.open === open) return;
    this.open = open;
    if (open) {
      this.mount();
      this.render();
    } else {
      this.root?.remove();
      this.root = null;
    }
  }

  /**
   * Accept server state.
   *
   * A PUSH, not a poll: the server sends this on join, after every accept, claim
   * and credited kill. Re-rendering on arrival is what makes a counter tick up
   * while the panel is open — the alternative is a log that only refreshes when
   * the player reopens it and shows 49/50 long after the 50th kill.
   *
   * Never merges into `this.quests` element-by-element: the server sends the
   * WHOLE list every time, because it is the only thing that knows the chain
   * state, and a client-side merge would reintroduce the second source of truth
   * this panel exists to avoid.
   */
  applyServerState(quests: readonly QuestView[], millisUntilDailyReset: number): void {
    this.quests = quests;
    this.millisUntilDailyReset = millisUntilDailyReset;
    this.ensureButton();
    this.refreshButtonLabel();
    if (this.open) this.render();
  }

  /**
   * Show a message under the panel.
   *
   * Comes from `QUEST_REFUSED` or a local runtime notice rather than being
   * inferred from a state that did not change. Without it a locked rung produces
   * a button that does nothing and no explanation, which reads as a broken UI
   * rather than as a chain.
   *
   * @param seconds how long to keep the note. Ignored while the panel is closed —
   *   a notice that expires before it was ever displayed is worse than a
   *   persistent one, and the panel has no timer to run anyway. The runtime port
   *   passes a duration because the server may change this to a countdown later.
   */
  showRefusal(message: string, failed: boolean, _seconds?: number): void {
    this.noteText = message;
    this.noteColor = failed ? '#d08080' : '#8fbf8f';
    if (this.open) this.render();
  }

  private ensureButton(): void {
    if (this.buttonEl || this.disposed || typeof document === 'undefined') return;
    const button = document.createElement('button');
    button.id = 'aurelia-questlog-button';
    button.type = 'button';
    button.style.cssText = STYLE.button;
    button.style.display = this.visible ? 'flex' : 'none';
    button.setAttribute('aria-label', 'Open quest log');
    button.addEventListener('click', () => this.toggle());
    document.body.appendChild(button);
    this.buttonEl = button;
    this.refreshButtonLabel();
  }

  /**
   * The button shows how many things want attention.
   *
   * Ready quests get a count, because "ready to turn in" is the one state a
   * player must not have to go looking for — a quest you finished silently is a
   * quest you did not do.
   */
  private refreshButtonLabel(): void {
    if (!this.buttonEl) return;
    const ready = this.quests.filter((quest) => quest.state === 'ready').length;
    const active = this.quests.filter((quest) => quest.state === 'active').length;
    const suffix = ready > 0
      ? `  ${ready} ready`
      : active > 0 ? `  ${active} active` : '';
    this.buttonEl.textContent = `${this.open ? 'QUESTS ×' : 'QUESTS'}${suffix}`;
    this.buttonEl.setAttribute('aria-expanded', this.open ? 'true' : 'false');
  }

  private mount(): void {
    if (this.root || typeof document === 'undefined') return;
    const root = document.createElement('div');
    root.id = 'aurelia-questlog-panel';
    root.style.cssText = STYLE.panel;
    this.root = root;
    document.body.appendChild(root);
  }

  private render(): void {
    const root = this.root;
    if (!root) return;
    root.textContent = '';

    const title = document.createElement('h2');
    title.textContent = 'Quest Log';
    title.style.cssText = STYLE.h2;
    root.appendChild(title);

    const sub = document.createElement('p');
    sub.style.cssText = STYLE.sub;
    // The reset countdown is the server's own arithmetic, not a second
    // computation of the day boundary here — the panel and the server must never
    // disagree about when a daily rolls over.
    const reset = this.formatDuration(this.millisUntilDailyReset);
    sub.textContent = this.quests.length === 0
      ? (this.ports.isSessionActive() ? 'No quests here.' : 'Not in a session — quests are owned by the server.')
      : `Dailies reset in ${reset}  ·  J to close`;
    root.appendChild(sub);

    if (this.quests.length === 0) {
      const empty = document.createElement('div');
      empty.style.cssText = STYLE.objective;
      empty.textContent = 'Kill things to earn bounties.';
      root.appendChild(empty);
    }

    const ordered = [...this.quests].sort((a, b) => {
      const byState = STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state);
      return byState !== 0 ? byState : a.title.localeCompare(b.title);
    });

    for (const quest of ordered) {
      root.appendChild(this.renderQuest(quest));
    }

    const note = document.createElement('div');
    note.style.cssText = `${STYLE.note};color:${this.noteColor};`;
    note.textContent = this.noteText;
    root.appendChild(note);
  }

  private renderQuest(quest: QuestView): HTMLElement {
    const row = document.createElement('div');
    row.style.cssText = `${STYLE.row};border-left-color:${STATE_COLOR[quest.state]};`;
    row.style.opacity = quest.state === 'locked' ? '0.6' : '1';

    const left = document.createElement('div');

    const heading = document.createElement('div');
    heading.style.cssText = STYLE.title;
    // `textContent` — never `innerHTML`. See the file header.
    heading.textContent = quest.title;
    left.appendChild(heading);

    const state = document.createElement('div');
    state.style.cssText = 'font-size:10px;letter-spacing:1px;color:#8a7d63;';
    const cadence = quest.cadence === 'daily' ? 'DAILY' : 'BOUNTY';
    state.textContent = `${STATE_LABEL[quest.state]} · ${cadence}`;
    left.appendChild(state);

    if (quest.state !== 'locked') {
      const summary = document.createElement('div');
      summary.style.cssText = STYLE.summary;
      summary.textContent = quest.summary;
      left.appendChild(summary);
    }

    for (const objective of quest.objectives) {
      const line = document.createElement('div');
      line.style.cssText = STYLE.objective;
      const where = objective.npcId ? ` · ${objective.npcId}` : '';
      const mark = objective.complete ? '✔' : '•';
      line.textContent = `${mark} ${objective.current}/${objective.required} ${objective.kind}${where}`;
      if (objective.complete) line.style.color = '#8fbf8f';
      left.appendChild(line);
    }

    if (quest.state !== 'locked' && quest.state !== 'claimed') {
      const reward = document.createElement('div');
      reward.style.cssText = 'font-size:11px;color:#f7d15c;margin-top:4px;';
      reward.textContent = this.formatReward(quest);
      left.appendChild(reward);
    }

    row.appendChild(left);

    const action = this.renderAction(quest);
    if (action) row.appendChild(action);

    return row;
  }

  /**
   * The Accept / Turn in button, or null when the quest offers no action.
   *
   * A disabled button where an action would otherwise go, rather than nothing:
   * a row that changes shape between states makes the log jitter, and an `active`
   * quest that has no button tells the player nothing about what they are
   * supposed to do next.
   */
  private renderAction(quest: QuestView): HTMLElement | null {
    if (quest.state === 'locked' || quest.state === 'claimed') return null;

    const button = document.createElement('button');
    button.type = 'button';
    button.style.cssText = STYLE.action;

    const isAccept = quest.state === 'available';
    button.textContent = isAccept ? 'Accept' : quest.state === 'ready' ? 'Turn in' : 'In progress';
    button.disabled = !isAccept && quest.state !== 'ready';
    if (button.disabled) button.style.cssText += STYLE.actionDisabled;

    button.addEventListener('click', () => {
      // Send and do nothing else. No optimistic state change, no local counter,
      // no reward preview applied. The server pushes the truth a moment later,
      // and if it refuses, `showRefusal` says so.
      if (isAccept) {
        this.ports.acceptQuest(quest.id);
      } else {
        this.ports.claimQuest(quest.id);
      }
      this.noteText = '';
      this.render();
    });

    return button;
  }

  private formatReward(quest: QuestView): string {
    const parts: string[] = [];
    if (quest.rewards.gold > 0) parts.push(`${quest.rewards.gold} gold`);
    for (const item of quest.rewards.items) {
      parts.push(`${item.count}x ${item.itemId}`);
    }
    if (quest.rewards.weaponPlusTierSteps > 0) {
      const steps = quest.rewards.weaponPlusTierSteps;
      parts.push(`${steps} weapon +step${steps === 1 ? '' : 's'}`);
    }
    return parts.length > 0 ? `Reward: ${parts.join(' · ')}` : 'Reward: nothing yet';
  }

  /** `4h 12m` / `12m 30s` / `40s`. Never `0m`, which reads as broken. */
  private formatDuration(ms: number): string {
    if (!Number.isFinite(ms) || ms <= 0) return 'now';
    const totalSeconds = Math.floor(ms / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    if (hours > 0) return `${hours}h ${minutes}m`;
    if (minutes > 0) return `${minutes}m ${seconds}s`;
    return `${seconds}s`;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    while (this.disposers.length > 0) this.disposers.pop()?.();
    this.root?.remove();
    this.root = null;
    this.buttonEl?.remove();
    this.buttonEl = null;
    this.open = false;
    this.active = false;
  }
}