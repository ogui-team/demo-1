/**
 * NPCConversationUI — classic RPG dialogue box rendered in the DOM.
 *
 * Shows NPC name, dialogue text, and conversation options (chitchat / accept
 * quest / turn in quest / leave). All user-facing text is rendered via
 * `textContent` only — never `innerHTML` — so NPC dialogue cannot be an XSS
 * vector even if authored content is tampered with on the wire.
 *
 * THE CAPTION STRIP
 * ------------------
 * Every NPC line is ALSO rendered as a caption at the bottom of the screen,
 * in the classic subtitle position, and announced politely to assistive
 * technology. The caption is an ADDITION to the dialogue box, never a
 * replacement: turning captions off hides the strip and leaves the dialogue
 * box exactly as it was, so the preference can never take information away
 * from a player who switched it on by accident.
 *
 * The preference is read HERE, and this is the only place it is read — a
 * caption that nobody asked for is a strip of text over the game.
 *
 * Layer: 4-runtime.
 */

import { isCaptionsEnabled } from '@engine/2-systems/render/ui/AccessibilityPreferences';

const Z_INDEX = '8800';

const STYLE = {
  backdrop: [
    'position:fixed',
    'inset:0',
    'background:rgba(0,0,0,0.55)',
    'z-index:' + Z_INDEX,
    'pointer-events:auto',
    'display:flex',
    'align-items:center',
    'justify-content:center',
  ].join(';'),
  box: [
    'width:min(560px,90vw)',
    'max-height:70vh',
    'overflow:auto',
    'background:rgba(14,13,11,0.97)',
    'border:2px solid #8a6a32',
    'color:#efe4c8',
    'font-family:Georgia,serif',
    'padding:22px 24px',
    'box-shadow:0 24px 80px rgba(0,0,0,0.8)',
    'pointer-events:auto',
    'display:flex',
    'flex-direction:column',
    'gap:16px',
  ].join(';'),
  header: [
    'display:flex',
    'align-items:center',
    'gap:10px',
    'border-bottom:1px solid #3a3228',
    'padding-bottom:8px',
  ].join(';'),
  npcName: [
    'font-size:16px',
    'color:#f2d06b',
    'font-weight:bold',
    'letter-spacing:1px',
  ].join(';'),
  dialogue: [
    'font-size:14px',
    'line-height:1.6',
    'color:#efe4c8',
    'white-space:pre-wrap',
    'margin:0',
  ].join(';'),
  options: [
    'display:flex',
    'flex-direction:column',
    'gap:8px',
    'margin-top:8px',
  ].join(';'),
  option: [
    'display:flex',
    'align-items:center',
    'gap:10px',
    'padding:10px 14px',
    'background:rgba(26,22,17,0.8)',
    'border:1px solid #5a4a38',
    'color:#efe4c8',
    'font-family:Georgia,serif',
    'font-size:13px',
    'cursor:pointer',
    'text-align:left',
    'pointer-events:auto',
    'transition:background 0.1s',
  ].join(';'),
  optionHover: 'background:rgba(58,50,40,0.9);border-color:#8a6a32;',
  optionDisabled: 'opacity:0.5;cursor:not-allowed;',
  hint: [
    'font-size:11px',
    'color:#8a7a62',
    'margin-left:8px',
  ].join(';'),
  message: [
    'position:fixed',
    'top:20px',
    'left:50%',
    'transform:translateX(-50%)',
    'padding:8px 16px',
    'background:rgba(26,22,17,0.95)',
    'border:1px solid #8a6a32',
    'color:#f2d06b',
    'font-family:Georgia,serif',
    'font-size:13px',
    'z-index:' + (Number(Z_INDEX) + 100),
    'pointer-events:none',
    'border-radius:4px',
  ].join(';'),
  /**
   * THE CAPTION STRIP.
   *
   * A caption is the bottom-of-the-screen rendering of something SPOKEN, and
   * it is the only rendering of it that a player who cannot hear the line
   * can read. It sits in the classic subtitle position, it is high contrast,
   * and it is announced politely rather than interrupting.
   */
  caption: [
    'position:fixed',
    'bottom:48px',
    'left:50%',
    'transform:translateX(-50%)',
    'max-width:min(760px,86vw)',
    'padding:10px 18px',
    'background:rgba(8,8,10,0.88)',
    'border:1px solid rgba(255,255,255,0.28)',
    'border-radius:8px',
    'color:#ffffff',
    'font-family:Georgia,serif',
    'font-size:17px',
    'line-height:1.45',
    'text-align:center',
    'text-shadow:0 2px 6px rgba(0,0,0,0.95)',
    'z-index:' + (Number(Z_INDEX) - 1),
    'pointer-events:none',
  ].join(';'),
  captionSpeaker: [
    'display:block',
    'font-size:12px',
    'letter-spacing:1px',
    'text-transform:uppercase',
    'color:#f2d06b',
    'margin-bottom:4px',
  ].join(';'),
} as const;

/** How long a caption stays on screen before it fades itself out. */
const CAPTION_DURATION_MS = 7000;

interface ConversationOption {
  kind: 'chitchat' | 'accept' | 'claim' | 'leave';
  label: string;
  questId?: string;
  enabled: boolean;
  hint?: string;
}

export class NPCConversationUI {
  private root: HTMLDivElement | null = null;
  private box: HTMLDivElement | null = null;
  private disposed = false;
  private messageTimer: ReturnType<typeof setTimeout> | null = null;
  /** The caption strip currently on screen, if any. */
  private captionEl: HTMLDivElement | null = null;
  private captionTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.build();
  }

  private build(): void {
    if (this.disposed) return;

    this.root = document.createElement('div');
    this.root.className = 'npc-conversation';
    this.root.style.cssText = STYLE.backdrop;
    this.root.addEventListener('click', (event) => {
      // Clicking the backdrop closes the conversation.
      if (event.target === this.root) {
        this.close();
      }
    });

    this.box = document.createElement('div');
    this.box.className = 'npc-conversation-box';
    this.box.style.cssText = STYLE.box;
    this.root.appendChild(this.box);

    document.body.appendChild(this.root);
    this.root.style.display = 'none';
  }

  /** Open the conversation box. */
  open(npcId: string, npcLabel: string, dialogueText: string, options: ConversationOption[]): void {
    if (!this.box || this.disposed) return;

    // Header.
    const header = document.createElement('div');
    header.className = 'npc-conversation-header';
    header.style.cssText = STYLE.header;

    const name = document.createElement('div');
    name.className = 'npc-name';
    name.style.cssText = STYLE.npcName;
    name.textContent = npcLabel; // textContent only — XSS impossible

    header.appendChild(name);
    this.box.appendChild(header);

    // Dialogue text.
    const dialogueEl = document.createElement('p');
    dialogueEl.className = 'npc-dialogue';
    dialogueEl.style.cssText = STYLE.dialogue;
    dialogueEl.textContent = dialogueText; // textContent only — XSS impossible

    this.box.appendChild(dialogueEl);

    // Options.
    const optionsEl = document.createElement('div');
    optionsEl.className = 'npc-options';
    optionsEl.style.cssText = STYLE.options;

    for (const option of options) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'npc-option';
      btn.style.cssText = STYLE.option + (option.enabled ? '' : ' ' + STYLE.optionDisabled);
      btn.disabled = !option.enabled;

      const label = document.createElement('span');
      label.textContent = option.label; // textContent only
      btn.appendChild(label);

      if (option.hint) {
        const hint = document.createElement('span');
        hint.className = 'npc-hint';
        hint.style.cssText = STYLE.hint;
        hint.textContent = option.hint; // textContent only
        btn.appendChild(hint);
      }

      btn.addEventListener('click', () => {
        if (!option.enabled) return;
        this.close();
        this.onSelect(option);
      });

      btn.addEventListener('mouseenter', () => {
        if (!option.enabled) return;
        btn.style.cssText = STYLE.option + ' ' + STYLE.optionHover;
      });
      btn.addEventListener('mouseleave', () => {
        btn.style.cssText = STYLE.option + (option.enabled ? '' : ' ' + STYLE.optionDisabled);
      });

      optionsEl.appendChild(btn);
    }

    this.box.appendChild(optionsEl);

    if (this.root) {
      this.root.style.display = 'flex';
    }

    // THE READER OF THE CAPTIONS PREFERENCE.
    //
    // The line is spoken by the NPC, so it is captioned at the bottom of the
    // screen and announced politely to assistive technology. The dialogue
    // box above is untouched either way: the caption ADDS a reading of the
    // line, it never replaces the one the player is already reading.
    if (isCaptionsEnabled()) {
      this.showCaption(npcLabel, dialogueText);
    } else {
      this.hideCaption();
    }
  }

  /**
   * Show a caption at the bottom of the screen.
   *
   * The element is REPLACED rather than updated, so a repeated line is
   * announced again: assistive technology announces a CHANGE, and a caption
   * that says the same words twice in a row would otherwise stay silent the
   * second time.
   */
  showCaption(speaker: string, text: string): void {
    if (this.disposed) return;
    this.hideCaption();

    const el = document.createElement('div');
    el.className = 'npc-caption';
    el.setAttribute('role', 'status');
    // Polite, not assertive: a caption interrupts whatever the player was
    // doing. `aria-atomic` so the whole caption — speaker AND line — is read
    // as one utterance.
    el.setAttribute('aria-live', 'polite');
    el.setAttribute('aria-atomic', 'true');
    el.style.cssText = STYLE.caption;

    if (speaker) {
      const speakerEl = document.createElement('span');
      speakerEl.className = 'npc-caption-speaker';
      speakerEl.style.cssText = STYLE.captionSpeaker;
      speakerEl.textContent = speaker; // textContent only — XSS impossible
      el.appendChild(speakerEl);
    }

    const textEl = document.createElement('span');
    textEl.className = 'npc-caption-text';
    textEl.textContent = text; // textContent only — XSS impossible
    el.appendChild(textEl);

    document.body.appendChild(el);
    this.captionEl = el;

    this.captionTimer = setTimeout(() => {
      this.captionTimer = null;
      this.hideCaption();
    }, CAPTION_DURATION_MS);
  }

  /** Remove the caption strip, if there is one. */
  hideCaption(): void {
    if (this.captionTimer) {
      clearTimeout(this.captionTimer);
      this.captionTimer = null;
    }
    if (this.captionEl) {
      this.captionEl.remove();
      this.captionEl = null;
    }
  }

  /** Close the conversation box. */
  close(): void {
    if (!this.root || this.disposed) return;
    this.root.style.display = 'none';
    this.hideCaption();
    if (this.box) {
      // Remove all children.
      while (this.box.firstChild) {
        this.box.removeChild(this.box.firstChild);
      }
    }
    this.onSelect?.({ kind: 'leave', label: 'Leave', enabled: true });
  }

  /** Show a transient message. */
  showMessage(text: string): void {
    if (this.disposed) return;

    if (this.messageTimer) {
      clearTimeout(this.messageTimer);
      this.messageTimer = null;
    }

    // Remove any existing message.
    const existing = document.querySelector('.npc-message');
    if (existing) existing.remove();

    const el = document.createElement('div');
    el.className = 'npc-message';
    el.style.cssText = STYLE.message;
    el.textContent = text; // textContent only — XSS impossible

    document.body.appendChild(el);

    this.messageTimer = setTimeout(() => {
      el.remove();
      this.messageTimer = null;
    }, 3000);
  }

  /** Set the option selection callback. */
  onSelect: (option: ConversationOption) => void = () => {};

  /** Dispose — remove from DOM. */
  dispose(): void {
    this.disposed = true;
    if (this.messageTimer) {
      clearTimeout(this.messageTimer);
      this.messageTimer = null;
    }
    this.hideCaption();
    if (this.root && this.root.parentNode) {
      this.root.parentNode.removeChild(this.root);
    }
    this.root = null;
    this.box = null;
  }
}
