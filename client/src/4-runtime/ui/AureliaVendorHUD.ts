import { gameBus } from '@engine/1-kernel/core/public-api';
import * as Engine from '@engine/4-runtime/runtime/foundation/EngineRuntimeApi';
import { isActionBindingActive, keyCapForAction } from '@engine/0-foundation/foundation/KeybindingStore';
import {
  AURELIA_SKILLS,
  type AureliaEconomyService,
  type AureliaVendorDefinition,
  type AureliaVendorEntry,
} from '../runtime/coordinators/AureliaEconomyService';

const STYLE = {
  root: [
    'position:fixed', 'left:50%', 'top:50%', 'transform:translate(-50%,-50%)',
    'width:min(760px,90vw)', 'max-height:82vh', 'overflow:auto',
    'background:rgba(14,13,11,0.96)', 'border:2px solid #8a6a32',
    'border-radius:0', 'color:#efe4c8', 'z-index:9600',
    'font-family:Georgia,serif', 'padding:20px 22px',
    'box-shadow:0 18px 60px rgba(0,0,0,0.7)',
  ].join(';'),
  hud: [
    'position:fixed', 'right:18px', 'top:78px', 'padding:8px 14px',
    'background:rgba(14,13,11,0.82)', 'border:1px solid #8a6a32',
    'border-radius:0', 'color:#f7d15c', 'z-index:7900',
    'font-family:Georgia,serif', 'font-size:15px', 'pointer-events:none',
    // The gold readout is a number that changes on every kill. Tabular figures
    // keep the line from twitching as the digit count moves, and right-aligning
    // the digits means the eye tracks the value, not the label.
    'font-variant-numeric:tabular-nums',
  ].join(';'),
  h2: 'margin:0 0 4px;font-size:22px;color:#f2d06b;',
  sub: 'margin:0 0 16px;font-size:13px;color:#a99c80;',
  row: [
    'display:grid', 'grid-template-columns:1fr auto auto', 'gap:10px',
    'align-items:center', 'padding:8px 10px', 'margin-bottom:6px',
    'background:rgba(255,255,255,0.04)', 'border-radius:0',
  ].join(';'),
  name: 'font-size:15px;',
  price: 'font-size:14px;color:#f7d15c;white-space:nowrap;font-variant-numeric:tabular-nums;',
  buy: [
    'padding:6px 14px', 'background:#5c4322', 'color:#f2e6c8',
    'border:1px solid #8a6a32', 'border-radius:0', 'cursor:pointer',
    'font-family:Georgia,serif', 'font-size:13px',
  ].join(';'),
  buyDisabled: 'opacity:0.4;cursor:not-allowed;',
  section: 'margin:18px 0 8px;font-size:15px;color:#c9b98f;border-top:1px solid #4a3a20;padding-top:12px;',
  note: 'font-size:12px;color:#b9a877;min-height:16px;margin-top:10px;',
} as const;

function descStyle(): string {
  return 'font-size:12px;color:#9d9683;';
}

/**
 * Vendor shop overlay plus a persistent gold readout. Disposal-safe and
 * mode-scoped: created on open, removed on close, and detached on dispose.
 */
export class AureliaVendorHUD {
  private root: HTMLDivElement | null = null;
  private goldHud: HTMLDivElement | null = null;
  /** Last string written to the gold counter; `update()` runs per frame. */
  private lastGoldHudText = '';
  private readonly disposers: Array<() => void> = [];
  private active = false;
  private openVendor: AureliaVendorDefinition | null = null;

  /**
   * Called when the player closes the shop by button or key.
   *
   * WHY THIS IS A CALLBACK AND NOT `setVendor(null)`: closing has to be ANNOUNCED.
   * The shop auto-opens on proximity, so a silent close is undone on the very next
   * frame — the button worked perfectly and appeared to do nothing. The director
   * owns the ring test, so it owns the latch; this HUD cannot know whether the
   * player has walked away.
   *
   * Optional, and a missing callback degrades to the old behaviour (close, and
   * possibly reopen) rather than to a broken button.
   */
  onCloseRequested?: (vendorId: string) => void;

  /**
   * Server-authoritative purchase path (hub MP, G4-T1). When set, buys go
   * to the server (which debits real gold and grants into the real
   * inventory) and the local economy purchase is skipped entirely — a
   * client-side grant the next INVENTORY_SYNC would overwrite is worse
   * than waiting for the verdict. Unset = offline/local economy as before.
   */
  remoteBuy?: {
    send: (vendorId: string, entryId: string) => void;
    onResult: (cb: (result: { ok: boolean; reason: string | null; entryId: string; remainingGold: number }) => void) => () => void;
    /** True only while connected to a server session; offline buys stay local. */
    shouldUse: () => boolean;
  };
  private remoteResultUnsubscribe: (() => void) | null = null;
  private remoteResultHandler: ((result: { ok: boolean; reason: string | null; entryId: string; remainingGold: number }) => void) | null = null;

  constructor(private readonly economy: AureliaEconomyService) {
    // `DUMMY_ENEMY_KILLED` is declared in `GameEvents` now, so the payload is
    // typed here. The `payload: any` this used to need was the compiler reporting
    // that the event had no schema at all — which for a MONEY path means a
    // renamed emitter field would have paid a bounty for an undefined variant.
    this.disposers.push(gameBus.on('DUMMY_ENEMY_KILLED', (payload) => {
      if (!this.active) return;
      const variantId = typeof payload.variantId === 'string' ? payload.variantId : '';
      const gold = this.economy.grantKillReward(variantId);
      if (gold > 0) this.refreshGoldHud();
    }));

    // ── A CLOSE KEY, because the panel advertised one and had none ──────────
    //
// The panel's own button names the interact key and there was no handler
// anywhere in this class. Walking away was the ONLY way to close it — which
    // became a real trap the moment the smith moved near the player spawn, since
    // you then start the game looking at a shop you cannot dismiss.
    //
    // E, because the button says E. CAPTURE phase, and `stopImmediatePropagation`
    // only while a shop is actually open: an always-on handler would swallow `E`
    // in every mode, including the ones with no shop, which is how a context key
    // turns into a dead key. Gated on `this.openVendor` for the same reason.
    const onKeyDown = (event: KeyboardEvent) => {
      if (!this.openVendor) return;
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      // The interact binding, read from the store — the same key the director
      // opens the shop with and the same one every frontier panel's close
      // path answers to. A literal here closed the shop on a key the player
      // may have unbound and refused the one they moved it to.
      if (!isActionBindingActive(event, 'interact')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      this.requestClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    this.disposers.push(() => {
      window.removeEventListener('keydown', onKeyDown, true);
    });
  }

  /**
   * Closes the panel if it is open.
   *
   * Public and returns a boolean, because the `E` key is only pressed when a shop
   * is open — the handler above gates on that itself, so this is the same check
   * made explicit for any future caller. Returning whether it CLOSED anything is
   * what lets a caller avoid `preventDefault` on a no-op press.
   */
  tryClose(): boolean {
    if (!this.openVendor) return false;
    this.requestClose();
    return true;
  }

  /**
   * Close, and tell the director so it stops re-opening.
   *
   * The callback runs FIRST and does the closing itself when it is wired, because
   * it also has to set the dismissal latch — doing `close()` here as well would be
   * harmless but would mean two owners of the same state transition.
   */
  private requestClose(): void {
    const vendorId = this.openVendor?.id;
    if (vendorId !== undefined && this.onCloseRequested) {
      this.onCloseRequested(vendorId);
      return;
    }
    this.close();
  }

  update(): void {
    this.refreshGoldHud();
  }

  dispose(): void {
    this.remoteResultUnsubscribe?.();
    this.remoteResultUnsubscribe = null;
    this.remoteResultHandler = null;
    while (this.disposers.length > 0) {
      this.disposers.pop()?.();
    }
    this.close();
    this.goldHud?.remove();
    this.goldHud = null;
    this.active = false;
  }

  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    if (!active) {
      this.close();
      this.goldHud?.remove();
      this.goldHud = null;
      return;
    }
    this.ensureGoldHud();
    this.refreshGoldHud();
  }

  /** Opens the shop for a vendor, or closes it when null. */
  setVendor(vendor: AureliaVendorDefinition | null): void {
    this.openVendor = vendor;
    if (!this.active) return;
    if (!vendor) {
      this.close();
      return;
    }
    this.render();
  }

  getOpenVendorId(): string | null {
    return this.openVendor?.id ?? null;
  }

  private close(): void {
    this.openVendor = null;
    this.root?.remove();
    this.root = null;
  }

  private ensureGoldHud(): void {
    if (this.goldHud || typeof document === 'undefined') return;
    this.goldHud = document.createElement('div');
    this.goldHud.id = 'aurelia-gold-hud';
    this.goldHud.style.cssText = STYLE.hud;
    document.body.appendChild(this.goldHud);
  }

  private refreshGoldHud(): void {
    if (!this.active) return;
    this.ensureGoldHud();
    if (!this.goldHud) return;
    const snapshot = this.economy.getSnapshot();
    const learned = snapshot.learnedSkillIds.length;
    // HUD-002: gold is an integer currency; never render its internal float. The
    // tester read "63.141333 HP" off this counter — a raw float wearing an
    // HP-shaped slot. Round it, and keep GOLD as the leading, unambiguous label.
    const gold = Math.round(snapshot.gold);
    // Write-on-change: `update()` runs every frame, but gold/kills/skills
    // change rarely — an identical textContent write still costs layout.
    const text =
      `GOLD ${gold}   ·   ${snapshot.enemiesFarmed} felled`
      + (learned > 0 ? `   ·   ${learned} skill${learned === 1 ? '' : 's'}` : '');
    if (text !== this.lastGoldHudText) {
      this.lastGoldHudText = text;
      this.goldHud.textContent = text;
    }
  }

  private render(): void {
    const vendor = this.openVendor;
    if (!vendor || typeof document === 'undefined') return;
    this.close();
    const root = document.createElement('div');
    root.id = 'aurelia-vendor-panel';
    root.style.cssText = STYLE.root;

    // Header row with title and X close button
    const headerRow = document.createElement('div');
    Object.assign(headerRow.style, {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: '8px',
    });
    const title = document.createElement('h2');
    title.textContent = vendor.name;
    title.style.cssText = STYLE.h2;
    title.style.margin = '0';
    headerRow.appendChild(title);

    // X close button
    const closeX = document.createElement('button');
    Object.assign(closeX.style, {
      width: '24px',
      height: '24px',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      background: 'transparent',
      border: 'none',
      color: '#888',
      fontSize: '16px',
      lineHeight: '1',
      cursor: 'pointer',
      padding: '0',
      borderRadius: '4px',
      transition: 'background 0.1s, color 0.1s',
    });
    closeX.textContent = '✕';
    closeX.title = `Close (${keyCapForAction('interact')})`;
    closeX.addEventListener('mouseenter', () => {
      closeX.style.background = 'rgba(255,255,255,0.1)';
      closeX.style.color = '#fff';
    });
    closeX.addEventListener('mouseleave', () => {
      closeX.style.background = 'transparent';
      closeX.style.color = '#888';
    });
    closeX.addEventListener('click', (e) => {
      e.stopPropagation();
      this.requestClose();
    });
    headerRow.appendChild(closeX);

    root.appendChild(headerRow);

    const sub = document.createElement('p');
    sub.textContent = `${this.economy.getGold()} gold  ·  ${vendor.faction === 'verdant' ? 'Verdant Deep' : 'Crown'}`;
    sub.style.cssText = STYLE.sub;
    root.appendChild(sub);

    root.appendChild(this.sectionLabel('Wares'));
    for (const entry of vendor.inventory) {
      if (entry.kind === 'item') root.appendChild(this.renderEntry(vendor, entry));
    }

    const learned = new Set(this.economy.getSnapshot().learnedSkillIds);
    const availableSkills = AURELIA_SKILLS.filter(
      (skill) => !learned.has(skill.id) && vendor.inventory.some((entry) => entry.itemId === `skill:${skill.id}`),
    );
    if (availableSkills.length > 0) {
      root.appendChild(this.sectionLabel('Teachings'));
      for (const skill of availableSkills) {
        root.appendChild(this.renderSkill(skill.id, skill.name, skill.description, skill.price, vendor.id));
      }
    }

    const note = document.createElement('div');
    note.id = 'aurelia-vendor-note';
    note.style.cssText = STYLE.note;
    root.appendChild(note);

    const close = document.createElement('button');
    // The label names the LIVE binding, so a player who moved "pick up /
    // interact" sees the key that actually closes the shop. The literal
    // "[E]" used to promise a key that stopped working the moment it moved.
    close.textContent = `Close  [${keyCapForAction('interact')}]`;
    close.style.cssText = `${STYLE.buy};margin-top:14px;`;
    close.addEventListener('click', () => this.requestClose());
    root.appendChild(close);

    // The shop is a modal surface opened by walking into a trigger, and the
    // player never clicks anything to open it. Without these three lines the
    // first Tab press after the shop appears focuses whatever was last focused
    // elsewhere in the page — usually nothing, so the Buy buttons are
    // unreachable by keyboard and show no focus ring at all.
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', `${vendor.name} shop`);
    close.focus();

    this.root = root;
    document.body.appendChild(root);
    this.refreshGoldHud();
  }

  private sectionLabel(text: string): HTMLElement {
    const element = document.createElement('div');
    element.textContent = text;
    element.style.cssText = STYLE.section;
    return element;
  }

  private renderEntry(vendor: AureliaVendorDefinition, entry: AureliaVendorEntry): HTMLElement {
    return this.renderRow(
      entry.description,
      entry.itemId.replace(/^weapon_/, '').replace(/_/g, ' '),
      `${entry.price}g`,
      vendor.id,
      entry.id,
      entry.price,
    );
  }

  private renderSkill(
    _skillId: string,
    name: string,
    description: string,
    price: number,
    vendorId: string,
  ): HTMLElement {
    return this.renderRow(`${name} — ${description}`, 'skill', `${price}g`, vendorId, `skill:${_skillId}`, price);
  }

  private renderRow(
    description: string,
    label: string,
    priceLabel: string,
    vendorId: string,
    entryId: string,
    price: number,
  ): HTMLElement {
    const row = document.createElement('div');
    row.style.cssText = STYLE.row;

    const left = document.createElement('div');
    const nameEl = document.createElement('div');
    nameEl.textContent = label;
    nameEl.style.cssText = STYLE.name;
    const descEl = document.createElement('div');
    descEl.textContent = description;
    descEl.style.cssText = descStyle();
    left.appendChild(nameEl);
    left.appendChild(descEl);
    row.appendChild(left);

    const priceEl = document.createElement('div');
    priceEl.style.cssText = STYLE.price;
    priceEl.textContent = priceLabel;
    row.appendChild(priceEl);

    const buy = document.createElement('button');
    const stock = this.economy.getRemainingStock(vendorId, entryId);
    const gold = this.economy.getGold();
    const affordable = gold >= price;
    const soldOut = stock <= 0;

    // "Sold out" and "you cannot afford this" are DIFFERENT situations and the
    // player needs to tell them apart at a glance: the first means come back
    // later, the second means earn money. Both used to render as the same
    // greyed "Buy", so the only way to find out was to try and read the note at
    // the bottom of the panel.
    buy.textContent = soldOut ? 'Sold out' : affordable ? 'Buy' : 'Need more gold';
    buy.disabled = soldOut || !affordable;
    buy.style.cssText = `${STYLE.buy}${buy.disabled ? STYLE.buyDisabled : ''}`;
    if (!soldOut && !affordable) {
      // Affordable-looking button that is not affordable reads as a bug; the
      // price column is dimmed instead, which points at the number that is
      // wrong rather than at the button.
      priceEl.style.opacity = '0.5';
    }

    // Hover and focus feedback. The buy button is the whole point of the
    // panel and gave no sign of being a control until it was pressed.
    buy.addEventListener('mouseenter', () => {
      if (!buy.disabled) buy.style.background = '#6d4f28';
    });
    buy.addEventListener('mouseleave', () => {
      buy.style.background = '';
    });
    buy.addEventListener('focus', () => {
      if (!buy.disabled) buy.style.background = '#6d4f28';
    });
    buy.addEventListener('blur', () => {
      buy.style.background = '';
    });
    buy.addEventListener('click', () => this.handlePurchase(vendorId, entryId));
    row.appendChild(buy);

    return row;
  }

  private handlePurchase(vendorId: string, entryId: string): void {
    // Skill entries stay on the local economy path even when connected:
    // the server refuses skill grants (they live on the character record,
    // which sessions do not mutate at runtime — see GameSession.buyVendorItem).
    const entryKind = this.openVendor?.inventory.find((e) => e.id === entryId)?.kind;
    if (this.remoteBuy?.shouldUse() && entryKind !== 'skill') {
      // Server decides: debit + grant happen there, verdict comes back as
      // VENDOR_RESULT. Subscribe once; render on verdict (stock/gold are
      // server state now, the local mirror follows via INVENTORY_SYNC).
      this.remoteResultHandler ??= (result) => {
        this.render();
        this.showPurchaseResult(
          result.ok ? `Purchased. ${result.remainingGold}g remaining.` : (result.reason ?? 'Purchase failed.'),
          result.ok,
        );
      };
      this.remoteResultUnsubscribe ??= this.remoteBuy.onResult(this.remoteResultHandler);
      this.remoteBuy.send(vendorId, entryId);
      this.showPurchaseResult('Confirming with the vendor…', true);
      return;
    }
    const result = this.economy.purchase(vendorId, entryId);
    if (result.success) {
      // Rebuild FIRST: `render()` replaces the whole panel, so anything written
      // to the old note element is discarded along with it. The outcome is
      // therefore applied afterwards, to the element that survives.
      this.render();
      this.showPurchaseResult(
        result.granted
          ? `Learned ${result.granted.skillName} for ${result.granted.cost}g.`
          : `Purchased. ${result.remainingGold ?? 0}g remaining.`,
        true,
      );
      return;
    }
    this.showPurchaseResult(result.reason ?? 'Purchase failed.', false);
  }

  /**
   * Writes the outcome onto the note element of the current panel.
   *
   * The note is the only feedback a purchase produces and it sits at the bottom
   * of a scrolling list, so it also carries a coloured rule rather than being
   * left as a bare sentence. Success is green and refusal is red: a player who
   * has just paid 200g needs to know it landed without reading the whole line.
   */
  private showPurchaseResult(message: string, success: boolean): void {
    const note = this.root?.querySelector('#aurelia-vendor-note') as HTMLElement | null;
    if (!note) return;
    note.textContent = message;
    note.style.color = success ? '#8fbf8f' : '#d08080';
    note.style.borderLeft = `2px solid ${success ? '#8fbf8f' : '#d08080'}`;
    note.style.paddingLeft = '8px';
  }
}

/** Convenience export so callers can display the persistent gold readout. */
export function getAureliaGoldHudText(economy: AureliaEconomyService): string {
  const snapshot = economy.getSnapshot();
  // HUD-002: integer currency, rounded for display — no raw float in the HUD.
  return `GOLD ${Math.round(snapshot.gold)}`;
}

/** True when the local player is standing inside a vendor's interaction ring. */
export function findAureliaVendorAt(
  economy: AureliaEconomyService,
  x: number,
  z: number,
  maxDistance = 8,
): AureliaVendorDefinition | null {
  return economy.findNearestVendor(x, z, maxDistance);
}

/** Reads the local player XZ from the scene, for vendor proximity checks. */
export function getLocalPlayerXZ(): { x: number; z: number } | null {
  const player = Engine.getEntityManager()?.getEntities().find((entity) => entity.hasComponent('localPlayer'));
  if (!player) return null;
  const position = player.getPosition();
  return { x: position.x, z: position.z };
}
