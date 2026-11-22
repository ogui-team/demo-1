/**
 * Client-side party state.
 *
 * A thin, observable mirror of the server's roster. It owns no rules: capacity,
 * leadership and invite expiry are answered by the server, and this class only
 * stores the last `PartyState` and forwards commands.
 */

import type { PartyCommand, PartyInviteState, PartyState } from '@shared/contracts';

export interface PartyClientOptions {
  send: (command: PartyCommand) => void;
  subscribeState: (cb: (party: PartyState | null) => void) => () => void;
  subscribeInvite: (cb: (invite: PartyInviteState) => void) => () => void;
  subscribeEvent: (cb: (message: string) => void) => () => void;
  subscribeError: (cb: (reason: string, message: string) => void) => () => void;
}

type PartyListener = (party: PartyState | null) => void;
type InviteListener = (invite: PartyInviteState) => void;
type EventListener = (message: string) => void;
type ErrorListener = (reason: string, message: string) => void;

export class PartyClient {
  private readonly options: PartyClientOptions;
  private readonly unsubscribers: Array<() => void> = [];
  private readonly partyListeners = new Set<PartyListener>();
  private readonly inviteListeners = new Set<InviteListener>();
  private readonly eventListeners = new Set<EventListener>();
  private readonly errorListeners = new Set<ErrorListener>();
  private party: PartyState | null = null;

  constructor(options: PartyClientOptions) {
    this.options = options;
    this.unsubscribers.push(options.subscribeState((party) => this.setParty(party)));
    this.unsubscribers.push(options.subscribeInvite((invite) => {
      for (const listener of this.inviteListeners) listener(invite);
    }));
    this.unsubscribers.push(options.subscribeEvent((message) => {
      for (const listener of this.eventListeners) listener(message);
    }));
    this.unsubscribers.push(options.subscribeError((reason, message) => {
      for (const listener of this.errorListeners) listener(reason, message);
    }));
  }

  getParty(): PartyState | null {
    return this.party;
  }

  invite(targetPlayerId: string): void {
    this.options.send({ type: 'PARTY_INVITE', targetPlayerId });
  }

  accept(partyId: string, inviterPlayerId: string): void {
    this.options.send({ type: 'PARTY_ACCEPT', partyId, inviterPlayerId });
  }

  decline(partyId: string, inviterPlayerId: string): void {
    this.options.send({ type: 'PARTY_DECLINE', partyId, inviterPlayerId });
  }

  leave(): void {
    this.options.send({ type: 'PARTY_LEAVE' });
  }

  kick(targetPlayerId: string): void {
    this.options.send({ type: 'PARTY_KICK', targetPlayerId });
  }

  disband(): void {
    this.options.send({ type: 'PARTY_DISBAND' });
  }

  onPartyChange(listener: PartyListener): () => void {
    this.partyListeners.add(listener);
    return () => this.partyListeners.delete(listener);
  }

  onInvite(listener: InviteListener): () => void {
    this.inviteListeners.add(listener);
    return () => this.inviteListeners.delete(listener);
  }

  onEvent(listener: EventListener): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  onError(listener: ErrorListener): () => void {
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }

  dispose(): void {
    for (const unsubscribe of this.unsubscribers) unsubscribe();
    this.unsubscribers.length = 0;
    this.partyListeners.clear();
    this.inviteListeners.clear();
    this.eventListeners.clear();
    this.errorListeners.clear();
    this.party = null;
  }

  private setParty(party: PartyState | null): void {
    this.party = party;
    for (const listener of this.partyListeners) listener(party);
  }
}