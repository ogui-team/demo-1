/**
 * Notice board panel — read pinned posts, pin your own.
 *
 * DOM overlay in the RaidPanel mould. The server owns the list (rate limit,
 * length cap, entry cap); this panel only renders `RP_NOTICE_BOARD` entries
 * and forwards post intents. `maxLength` mirrors the contract constant so
 * the input refuses what the server would refuse anyway.
 */

import { OGUI } from '@engine/2-systems/render/ui/OGUITheme';
import {
  RP_NOTICE_BOARD_MAX_TEXT_LENGTH,
  type RPNoticeBoardEntry,
} from '@shared/contracts';

export interface NoticeBoardPanelConfig {
  readonly onPost: (text: string) => void;
  readonly onRefresh: () => void;
}

export class NoticeBoardPanel {
  private readonly root: HTMLDivElement;
  private readonly list: HTMLDivElement;
  private readonly input: HTMLInputElement;
  private disposed = false;

  constructor(
    private readonly config: NoticeBoardPanelConfig,
    host: HTMLElement | null = typeof document === 'undefined' ? null : document.body,
  ) {
    this.root = document.createElement('div');
    this.root.style.cssText = [
      'position: fixed',
      'left: 50%',
      'top: 50%',
      'transform: translate(-50%, -50%)',
      `z-index: ${OGUI.zDialog}`,
      `background: ${OGUI.bgPanel}`,
      'border: 1px solid rgba(200, 200, 200, 0.3)',
      'border-radius: 6px',
      'padding: 16px 20px',
      'display: none',
      'pointer-events: auto',
      `color: ${OGUI.textPri}`,
      'font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      'min-width: 420px',
      'max-width: 560px',
    ].join(';');

    const heading = document.createElement('div');
    heading.textContent = 'NOTICE BOARD';
    heading.style.cssText = 'letter-spacing: 0.16em; margin-bottom: 10px; text-align: center;';
    this.root.appendChild(heading);

    this.list = document.createElement('div');
    this.list.style.cssText = 'max-height: 300px; overflow-y: auto; margin-bottom: 12px; display: flex; flex-direction: column; gap: 6px;';
    this.root.appendChild(this.list);

    const postRow = document.createElement('div');
    postRow.style.cssText = 'display: flex; gap: 6px;';
    this.input = document.createElement('input');
    this.input.type = 'text';
    this.input.maxLength = RP_NOTICE_BOARD_MAX_TEXT_LENGTH;
    this.input.placeholder = 'Pin a notice…';
    this.input.style.cssText = 'flex: 1; background: rgba(255,255,255,0.08); color: inherit; border: 1px solid rgba(200,200,200,0.25); border-radius: 3px; padding: 4px 8px; font-size: 12px;';
    const postBtn = this.makeButton('Pin');
    postBtn.addEventListener('click', () => this.submit());
    this.input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') this.submit();
    });
    postRow.append(this.input, postBtn);
    this.root.appendChild(postRow);

    const btnRow = document.createElement('div');
    btnRow.style.cssText = 'display: flex; gap: 8px; justify-content: center; margin-top: 10px;';
    const refreshBtn = this.makeButton('Refresh');
    refreshBtn.addEventListener('click', () => this.config.onRefresh());
    const closeBtn = this.makeButton('Close');
    closeBtn.addEventListener('click', () => this.hide());
    btnRow.append(refreshBtn, closeBtn);
    this.root.appendChild(btnRow);

    host?.appendChild(this.root);
  }

  dispose(): void {
    this.disposed = true;
    this.root.remove();
  }

  show(entries?: readonly RPNoticeBoardEntry[]): void {
    if (this.disposed) return;
    this.root.style.display = 'block';
    if (entries) this.setEntries(entries);
  }

  hide(): void {
    this.root.style.display = 'none';
  }

  setEntries(entries: readonly RPNoticeBoardEntry[]): void {
    this.list.replaceChildren();
    if (entries.length === 0) {
      const empty = document.createElement('div');
      empty.textContent = 'Nothing pinned yet. Be the first.';
      empty.style.cssText = 'color: #9d9683;';
      this.list.appendChild(empty);
      return;
    }
    for (const entry of entries) {
      const row = document.createElement('div');
      row.style.cssText = 'background: rgba(255,255,255,0.04); border: 1px solid rgba(200,200,200,0.12); border-radius: 3px; padding: 5px 8px;';
      const text = document.createElement('div');
      text.textContent = entry.text;
      const author = document.createElement('div');
      author.textContent = `— ${entry.authorName}`;
      author.style.cssText = 'color: #9d9683; font-size: 10px; margin-top: 2px;';
      row.append(text, author);
      this.list.appendChild(row);
    }
  }

  private submit(): void {
    const text = this.input.value.trim();
    if (!text) return;
    this.config.onPost(text);
    this.input.value = '';
  }

  private makeButton(label: string): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.style.cssText = 'background: rgba(255,255,255,0.08); color: inherit; border: 1px solid rgba(200,200,200,0.25); border-radius: 3px; padding: 3px 10px; font-size: 11px; cursor: pointer;';
    return button;
  }
}
