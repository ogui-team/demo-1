/**
 * Minimal party roster panel.
 *
 * The panel is the only surface that shows an INVITE: a roster that hides
 * itself until the first member joins would hide the invitation that creates
 * the first member. It owns no rules and reads only the state the client holds.
 */

import { OGUI } from '@engine/2-systems/render/ui/OGUITheme';
import type { PartyInviteState, PartyState } from '@shared/contracts';
import type { PartyClient } from '../../3-network/network/PartyClient';

const NOTICE_MS = 6_000;

export class PartyPanel {
  private readonly root: HTMLDivElement;
  private readonly list: HTMLDivElement;
  private readonly notice: HTMLDivElement;
  private readonly stopListening: () => void;
  private readonly stopInvite: () => void;
  private readonly stopError: () => void;
  private inviteBox: HTMLDivElement | null = null;
  private noticeTimer: number | null = null;

  constructor(private readonly client: PartyClient, host: HTMLElement | null = typeof document === 'undefined' ? null : document.body) {
    this.root = document.createElement('div');
    this.root.style.cssText = [
      'position: fixed',
      'left: 16px',
      'top: 96px',
      `z-index: ${OGUI.zDialog}`,
      `background: ${OGUI.bgPanel}`,
      'border: 1px solid rgba(200, 200, 200, 0.18)',
      'border-radius: 4px',
      'padding: 8px 10px',
      'min-width: 200px',
      'max-width: 320px',
      'pointer-events: none',
      `color: ${OGUI.textPri}`,
      'font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      'white-space: nowrap',
    ].join(';');

    const title = document.createElement('div');
    title.textContent = 'PARTY';
    title.style.cssText = `color: ${OGUI.textSec}; font-size: 10px; letter-spacing: 0.12em; margin-bottom: 6px;`;
    this.root.appendChild(title);

    this.list = document.createElement('div');
    this.root.appendChild(this.list);

    this.notice = document.createElement('div');
    this.notice.style.cssText = `display: none; margin-top: 6px; padding-top: 6px; border-top: 1px solid rgba(200,200,200,0.14); color: ${OGUI.textAct}; white-space: normal;`;
    this.root.appendChild(this.notice);

    host?.appendChild(this.root);
    this.stopListening = this.client.onPartyChange((party) => this.render(party));
    this.stopInvite = this.client.onInvite((invite) => this.showInvite(invite));
    this.stopError = this.client.onError((_reason, message) => this.showNotice(message));
    this.render(this.client.getParty());
  }

  dispose(): void {
    this.stopListening();
    this.stopInvite();
    this.stopError();
    this.hideInvite();
    if (this.noticeTimer !== null) window.clearTimeout(this.noticeTimer);
    this.noticeTimer = null;
    this.root.remove();
  }

  private render(party: PartyState | null): void {
    this.list.replaceChildren();

    if (!party || party.members.length === 0) {
      const empty = document.createElement('div');
      empty.textContent = 'No party';
      empty.style.cssText = `color: ${OGUI.textDim};`;
      this.list.appendChild(empty);
      return;
    }

    // A party state supersedes any pending invite: the invite that created this
    // party (or one answered elsewhere) must not linger over the roster.
    this.hideInvite();

    const caption = document.createElement('div');
    caption.textContent = `${party.members.length}/${party.maxSize}`;
    caption.style.cssText = `color: ${OGUI.textDim}; font-size: 10px; margin-bottom: 4px;`;
    this.list.appendChild(caption);

    for (const member of party.members) {
      const row = document.createElement('div');
      row.textContent = member.isLeader ? `${member.name} (leader)` : member.name;
      row.style.cssText = member.isLeader ? `color: ${OGUI.textWhite};` : `color: ${OGUI.textPri};`;
      this.list.appendChild(row);
    }
  }

  private showInvite(invite: PartyInviteState): void {
    this.hideInvite();

    const box = document.createElement('div');
    box.style.cssText = [
      'margin-top: 6px',
      'padding-top: 6px',
      'border-top: 1px solid rgba(200,200,200,0.14)',
      'display: flex',
      'flex-direction: column',
      'gap: 4px',
      'pointer-events: auto',
    ].join(';');

    const text = document.createElement('div');
    text.textContent = `${invite.inviterName} invited you to a party.`;
    text.style.cssText = `white-space: normal; color: ${OGUI.textAct};`;
    box.appendChild(text);

    const row = document.createElement('div');
    row.style.cssText = 'display: flex; gap: 6px;';

    const accept = document.createElement('button');
    accept.type = 'button';
    accept.textContent = 'Accept';
    accept.style.cssText = this.buttonStyle();
    accept.addEventListener('click', () => {
      this.client.accept(invite.partyId, invite.inviterPlayerId);
      this.hideInvite();
    });

    const decline = document.createElement('button');
    decline.type = 'button';
    decline.textContent = 'Decline';
    decline.style.cssText = this.buttonStyle();
    decline.addEventListener('click', () => {
      this.client.decline(invite.partyId, invite.inviterPlayerId);
      this.hideInvite();
    });

    row.append(accept, decline);
    box.appendChild(row);

    this.root.appendChild(box);
    this.inviteBox = box;
  }

  private hideInvite(): void {
    this.inviteBox?.remove();
    this.inviteBox = null;
  }

  private buttonStyle(): string {
    return [
      'pointer-events: auto',
      'cursor: pointer',
      `background: ${OGUI.bgSelected}`,
      `color: ${OGUI.textWhite}`,
      'border: 1px solid rgba(200,200,200,0.25)',
      'border-radius: 3px',
      'padding: 2px 8px',
      'font: inherit',
    ].join(';');
  }

  private showNotice(message: string): void {
    this.notice.textContent = message;
    this.notice.style.display = 'block';
    if (this.noticeTimer !== null) window.clearTimeout(this.noticeTimer);
    this.noticeTimer = window.setTimeout(() => {
      this.notice.style.display = 'none';
      this.noticeTimer = null;
    }, NOTICE_MS);
  }
}