/**
 * MainMenuRenderer (NEXUS ENGINE - High Performance Edition)
 *
 * Zero GPU-readback overhead, no backdrop-filter blur thrashing on Three.js canvas.
 */

import { DEFAULT_NEWS_FEED, type NewsEntry, type NewsFeed } from '@shared/contracts';

import { OGUI, injectOGUIStylesheet } from '@engine/2-systems/render/ui/OGUITheme';
import { fetchNewsFeed } from './NewsFeedClient';
import { t, onLocaleChange } from '@engine/0-foundation/foundation/i18n';

// ─── Types ────────────────────────────────────────────────────────────

export interface SubMenuItemDef {
  label: string;
  selected: boolean;
  header?: boolean;
  toggleState?: boolean;
  description?: string;
}

export interface SubMenuDef {
  title: string;
  items: SubMenuItemDef[];
  subtitle?: string;
}

// ─── Scrims ────────────────────────────────────────────────────────────

/** Behind every screen without a 3D backdrop: no vista to protect, so a flat fill. */
const MENU_SCRIM = 'rgba(6,11,22,0.93)';

/** Behind the screens that DO have the monolith: the vista is the content, so a gradient. */
const VISTA_SCRIM = 'linear-gradient(100deg, rgba(6,11,22,0.94) 0%, rgba(6,11,22,0.90) 38%, rgba(6,11,22,0.62) 68%, rgba(6,11,22,0.46) 100%)';

// ─── News tags ───────────────────────────────────────────────────────

/**
 * Colours for the known category chips on the updates panel.
 *
 * OWNED HERE AND NOWHERE ELSE: `NewsEntry.tag` is a free-form string (see
 * `news-feed.ts` — an operator editing JSON on a box is not a compiler), so
 * this map is a colour scheme and not a validation list. A tag that is not in
 * it renders as a NEUTRAL chip carrying the raw text — visible, spelled
 * correctly, just uncoloured. Dropping it, or guessing a colour, would make a
 * typo invisible, which is the `black-hole-classifier` shape wearing a chip.
 */
const NEWS_TAG_COLORS: Readonly<Record<string, string>> = {
  zones: '#7fd18b',
  weapons: '#ff9d6b',
  multiplayer: '#7fb2ff',
  quests: '#c79bff',
  fix: '#e0c67a',
  performance: '#6fd3c8',
  editor: '#8ea1be',
};

/** Fallback chip colour — readable, deliberately not one of the accents. */
const NEWS_TAG_FALLBACK_COLOR = '#8ea1be';

/**
 * The build stamp in the menu's footer.
 *
 * A PARAMETER of the localised string, not part of it: the version is a fact
 * about the build and the tagline around it is prose, and a translator should
 * never have to touch a version number to fix a sentence.
 */
const ENGINE_VERSION_STAMP = 'v0.3.2';

// ─── MainMenuRenderer ─────────────────────────────────────────────────

export class MainMenuRenderer {
  private root: HTMLDivElement;
  private contentRow: HTMLDivElement;
  private primaryColumn: HTMLDivElement;
  private titleEl: HTMLDivElement;
  private subtitleEl: HTMLDivElement;
  private listEl: HTMLDivElement;
  private versionEl: HTMLDivElement;
  private footerEl: HTMLDivElement;
  private accessoryHost: HTMLDivElement;
  private bottomHost: HTMLDivElement;
  private updatesBelow: HTMLDivElement;
  private closeBtn: HTMLButtonElement;

  onHover: ((index: number) => void) | null = null;
  onClick: ((index: number) => void) | null = null;
  onClose: (() => void) | null = null;

  private _currentItems: SubMenuItemDef[] = [];

  /**
   * The last rendered menu, kept so a language change can re-render it.
   *
   * The menu's ITEM LABELS come from the caller (data, not strings this
   * module owns) — but the toggle badges, the title row's chrome and the
   * updates panel are this module's, and they are TEXT.
   */
  private _currentDef: SubMenuDef | null = null;

  /** The last rendered feed, for the same reason. */
  private _lastFeed: NewsFeed | null = null;

  /** The last selected row, so a re-render keeps the selection. */
  private _selectedIndex = 0;

  /**
   * The language-change subscription.
   *
   * Released in `destroy()`: the renderer is created and destroyed with every
   * visit to the main menu, and a listener that outlives the panel keeps a
   * detached DOM tree alive.
   */
  private _unsubscribeLocale: (() => void) | null = null;

  /** Set by `destroy()`. A fetch that resolves late must not write into a dead panel. */
  private _destroyed = false;
  /** Whether the news feed has been requested visible in the accessory column. */
  private _updatesVisible = false;

  constructor() {
    injectOGUIStylesheet();
    this.root = document.createElement('div');
    this.root.id = 'cs-main-menu';
    this.applyRootStyle();

    this.contentRow = document.createElement('div');
    this.applyContentRowStyle();
    this.root.appendChild(this.contentRow);

    this.primaryColumn = document.createElement('div');
    this.applyPrimaryColumnStyle();
    this.contentRow.appendChild(this.primaryColumn);

    this.titleEl = document.createElement('div');
    this.applyTitleStyle();
    this.primaryColumn.appendChild(this.titleEl);

    this.closeBtn = document.createElement('button');
    this.closeBtn.type = 'button';
    this.closeBtn.textContent = '✕';
    this.closeBtn.title = t('menu.close');
    Object.assign(this.closeBtn.style, {
      marginLeft: 'auto',
      background: 'transparent',
      color: '#ffffff',
      border: '1px solid rgba(255, 255, 255, 0.3)',
      borderRadius: '6px',
      cursor: 'pointer',
      fontSize: '16px',
      padding: '2px 10px',
      lineHeight: '1',
      alignSelf: 'flex-start',
    });
    this.primaryColumn.appendChild(this.closeBtn);

    this.subtitleEl = document.createElement('div');
    this.applySubtitleStyle();
    this.primaryColumn.appendChild(this.subtitleEl);

    this.listEl = document.createElement('div');
    this.applyListStyle();
    this.primaryColumn.appendChild(this.listEl);

    this.footerEl = document.createElement('div');
    this.applyFooterStyle();
    this.primaryColumn.appendChild(this.footerEl);

    this.accessoryHost = document.createElement('div');
    this.applyAccessoryHostStyle();
    this.contentRow.appendChild(this.accessoryHost);

    // Bottom-centre host, for the sign-in controls.
    //
    // A THIRD mounting point, because the accessory column is the wrong place for a
    // sign-in form: it is a right-hand column sized for reference panels, so a login
    // form mounted there sits in the corner and reads as a debug panel — which is
    // exactly what it looked like. Account controls belong under the art, centred,
    // the way every game that has them does it, because that is where the eye lands
    // after reading the logo.
    //
    // Out of flow (`position: absolute`), so it does not disturb the column layout of
    // the root flex container above it.
    this.bottomHost = document.createElement('div');
    this.applyBottomHostStyle();
    this.root.appendChild(this.bottomHost);

    // Latest updates, in the right-hand accessory column beside the menu.
    //
    // Mounted INTO the accessory column so it sits beside the menu items rather
    // than below them — the panel reads as a sidebar, not a slab pasted over the
    // scene.
    this.updatesBelow = document.createElement('div');
    this.applyUpdatesBelowStyle();
    this.accessoryHost.appendChild(this.updatesBelow);

    this.versionEl = document.createElement('div');
    this.applyVersionStyle();
    this.versionEl.textContent = t('menu.version', { version: ENGINE_VERSION_STAMP });
    this.root.appendChild(this.versionEl);

    // Event delegation
    this.listEl.addEventListener('mouseover', (e: MouseEvent) => {
      const row = (e.target as HTMLElement).closest('[data-menu-index]') as HTMLElement | null;
      if (row) {
        const idx = parseInt(row.dataset.menuIndex!, 10);
        if (!isNaN(idx)) this.onHover?.(idx);
      }
    });

    this.listEl.addEventListener('mousedown', (e: MouseEvent) => {
      e.preventDefault();
      const row = (e.target as HTMLElement).closest('[data-menu-index]') as HTMLElement | null;
      if (row) {
        const idx = parseInt(row.dataset.menuIndex!, 10);
        if (!isNaN(idx)) this.onClick?.(idx);
      }
    });

    this.closeBtn.addEventListener('click', () => {
      this.onClose?.();
    });

    // The panel opens on the BUNDLED feed, so it is correct even with no
    // server behind it, and the live feed replaces it in place the moment it
    // lands. FIRED, not awaited: a menu accessory must not hold the boot
    // sequence — or the first frame — hostage to a round trip.
    this.renderNewsFeed(DEFAULT_NEWS_FEED);
    void this.refreshNewsFeed();

    // The menu is built in the active language, and a language change has to
    // RE-RENDER the text — a menu that said "Close menu (ESC)" in every
    // language was never localised at all.
    this._unsubscribeLocale = onLocaleChange(() => this._applyLocaleStrings());

    document.body.appendChild(this.root);
    this.hide();
  }

  /**
   * Re-render this panel's own text in the active language.
   *
   * The item LABELS are not re-rendered: they are data handed in by
   * `MainMenu`, and the caller owns their language. What IS re-rendered is
   * everything this module writes itself — the close button, the version
   * stamp, the toggle badges and the updates panel.
   */
  private _applyLocaleStrings(): void {
    if (this._destroyed) return;
    this.closeBtn.title = t('menu.close');
    this.versionEl.textContent = t('menu.version', { version: ENGINE_VERSION_STAMP });
    if (this._currentDef) {
      this.render(this._currentDef);
      // The selection is the caller's state, and a re-render drops it unless
      // it is put back.
      this.updateSelection(this._selectedIndex);
    }
    if (this._lastFeed) {
      this.renderNewsFeed(this._lastFeed);
    }
  }

  /**
   * Ask the server for the live feed and re-render the panel in place.
   *
   * Never rejects (`fetchNewsFeed` resolves on every path), so `void` is
   * honest here rather than a swallowed promise.
   */
  private async refreshNewsFeed(): Promise<void> {
    const feed = await fetchNewsFeed();
    if (this._destroyed) return;
    this.renderNewsFeed(feed);
  }

  // ─── Public API ──────────────────────────────────────────────────────

  render(def: SubMenuDef): void {
    this._currentDef = def;
    this._currentItems = def.items;
    this.titleEl.textContent = def.title;
    this.subtitleEl.textContent = def.subtitle ?? '';
    this.subtitleEl.style.display = def.subtitle ? 'block' : 'none';
    this.listEl.innerHTML = '';

    def.items.forEach((item, i) => {
      const row = document.createElement('div');
      this.applyRowStyle(row, item);

      if (!item.header) {
        row.dataset.menuIndex = String(i);
      }

      if (item.toggleState !== undefined) {
        const labelSpan = document.createElement('span');
        labelSpan.textContent = item.label;
        row.appendChild(labelSpan);

        const badge = document.createElement('span');
        badge.textContent = item.toggleState ? t('common.on') : t('common.off');
        badge.style.color = item.toggleState ? OGUI.toggleOn : OGUI.toggleOff;
        badge.style.marginLeft = '8px';
        badge.style.fontWeight = 'bold';
        row.appendChild(badge);
      } else {
        row.textContent = item.label;
      }

      if (item.description) {
        const desc = document.createElement('div');
        desc.textContent = item.description;
        desc.style.fontSize = '11px';
        desc.style.color = '#8ea1be';
        desc.style.marginTop = '2px';
        desc.style.lineHeight = '1.25';
        row.appendChild(desc);
      }

      this.listEl.appendChild(row);
    });
  }

  updateSelection(selectedIndex: number): void {
    this._selectedIndex = selectedIndex;
    const rows = this.listEl.children;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i] as HTMLDivElement;
      const item = this._currentItems[i];
      if (!item || item.header) continue;
      const isSelected = i === selectedIndex;
      row.style.color = isSelected ? '#ffffff' : '#dbe7f5';
      row.style.background = isSelected ? 'rgba(56, 120, 240, 0.35)' : 'rgba(255, 255, 255, 0.04)';
      row.style.borderLeftColor = isSelected ? '#7fb2ff' : 'transparent';
    }
  }

  setFooter(text: string): void {
    this.footerEl.textContent = text;
    this.footerEl.style.display = text ? 'block' : 'none';
  }

  /**
   * Show or hide the latest-updates feed.
   *
   * It is mounted on the ROOT, and it stays there. It used to be re-parented into the
   * accessory column on every show — an element whose containing block, and therefore
   * whose `left`/`transform`, changed with where it happened to sit at that moment. The
   * same three declarations of CSS then put it in a different place on different
   * navigations, which is what "the updates panel jumped around" was.
   */
  /**
   * Show or hide the latest-updates feed in the right-hand accessory column.
   *
   * The feed shares the accessory column with custom panels (settings, character
   * sheet, ...): a custom panel mounted via `setAccessoryPanel` takes over the
   * column and the feed steps aside, then returns when the custom panel is
   * cleared. The feed is (re)mounted into the column here rather than left as a
   * permanent constructor child, so `setAccessoryPanel(null)` can never tear it
   * down and leave the root screen without news — that was the bug where the
   * panel was detached from the DOM on every root render and never showed.
   */
  setUpdatesPanelVisible(visible: boolean): void {
    this._updatesVisible = visible;
    this.updatesBelow.style.display = visible ? 'grid' : 'none';
    if (visible) {
      // A custom panel owns the column; the feed is restored when it clears.
      if (this.accessoryHost.firstElementChild) return;
      this.accessoryHost.style.display = 'block';
      if (!this.accessoryHost.contains(this.updatesBelow)) {
        this.accessoryHost.appendChild(this.updatesBelow);
      }
    } else if (!this.accessoryHost.firstElementChild) {
      this.accessoryHost.style.display = 'none';
    }
  }

  /**
   * Mount a custom panel in the right-hand accessory column, replacing the news
   * feed. `null` clears the column and restores the feed when it is set visible.
   *
   * Separate from `setUpdatesPanelVisible` on purpose: the two hosts are
   * independent, and a screen that wants one must not have the other silently
   * emptied by a later render. Every screen decides its own panels in
   * `renderCurrent`, and the `else` branch there is what clears both.
   */
  setAccessoryPanel(element: HTMLElement | null): void {
    // The news feed shares this column; detach it so a custom panel has the
    // column to itself. `setUpdatesPanelVisible` restores it when the column
    // clears and the feed is still requested.
    this.updatesBelow.remove();
    this.accessoryHost.innerHTML = '';
    if (!element) {
      this.accessoryHost.style.display = 'none';
      return;
    }
    this.accessoryHost.style.display = 'block';
    this.accessoryHost.appendChild(element);
  }

  /**
   * Mount a panel bottom-centre. `null` clears it.
   *
   * Separate from `setAccessoryPanel` on purpose: the two hosts are independent, and
   * a screen that wants one must not have the other silently emptied by a later
   * render. Every screen decides its own panels in `renderCurrent`, and the `else`
   * branch there is what clears both.
   */
  setBottomPanel(element: HTMLElement | null): void {
    this.bottomHost.innerHTML = '';
    if (!element) {
      this.bottomHost.style.display = 'none';
      return;
    }
    this.bottomHost.style.display = 'flex';
    // The host is click-through; the panel is not. Set here rather than in the
    // panel's own styles so a caller can mount ANY element without having to know
    // the host swallows pointers.
    element.style.pointerEvents = 'auto';
    this.bottomHost.appendChild(element);
  }

  show(): void {
    this.root.style.display = 'flex';
  }

  /** Drop the bottom panel. Screens that mount nothing must clear it themselves. */
  clearBottomPanel(): void {
    this.setBottomPanel(null);
  }

  hide(): void {
    this.root.style.display = 'none';
  }

  destroy(): void {
    this._destroyed = true;
    if (this._unsubscribeLocale) {
      this._unsubscribeLocale();
      this._unsubscribeLocale = null;
    }
    this.root.remove();
  }

  // ─── Lightweight High-Performance Styling ────────────────────────────

  private applyRootStyle(): void {
    const s = this.root.style;
    s.position = 'fixed';
    s.top = '0';
    s.left = '0';
    s.width = '100vw';
    s.height = '100vh';
    s.display = 'flex';
    s.flexDirection = 'column';
    // CENTRED, not hugging the left edge.
    //
    // `alignItems` is the cross axis of a column, so this centres the content block
    // horizontally, and the symmetric padding is what actually makes it symmetric —
    // `8vw` on the left only was a deliberate-looking inset that put the whole menu in
    // the left eighth of a 16:9 window, with the sign-in controls nowhere near the
    // monolith behind them.
    s.alignItems = 'center';
    s.justifyContent = 'flex-start';
    s.padding = '60px 24px';
    s.zIndex = String(OGUI.zMenu);
    s.fontFamily = "'Inter', system-ui, sans-serif";
    s.userSelect = 'none';
    // TWO SCRIMS, SWITCHED IN `setVistaBackdrop()`.
    //
    // The vista is not behind every menu — it belongs to the sign-in screen and to host
    // match, and to nothing else — so the root menu is looking at whatever the main
    // menu's held frame happens to frame, which at boot is the character against the
    // clear colour. A vista-tuned gradient thinning to 46% on the right buys nothing
    // there: there is no vista to reveal, and the character shot only ever lived in the
    // left third.
    //
    // The vista screens keep the gradient: the monolith IS their backdrop, and the eye
    // has to land on the controls rather than on a tower.
    //
    // Neither scrim reaches zero opacity. A gradient that ends fully transparent makes
    // anything on the right unreadable over a bright backdrop, and legibility outranks
    // maximal backdrop for a screen people type a password into. The `backdrop-filter`
    // alternative was already rejected for GPU cost and stays rejected: a gradient is
    // free and does not readback.
    s.background = MENU_SCRIM;
    s.color = '#ffffff';
  }

  /**
   * The scrim is the one piece of this screen that has to know what is behind it, so it
   * is switched explicitly rather than derived from the menu's screen name — the renderer
   * is constructed with no knowledge of which screen is on, and `MainMenu` is the only
   * thing that knows.
   */
  setVistaBackdrop(active: boolean): void {
    this.root.style.background = active ? VISTA_SCRIM : MENU_SCRIM;
  }

  private applyContentRowStyle(): void {
    const s = this.contentRow.style;
    s.display = 'flex';
    s.alignItems = 'stretch';
    // Centred as a group, so the primary column and the accessory panel sit as one
    // centred block rather than the column alone drifting off to the left of it.
    s.justifyContent = 'center';
    s.gap = '32px';
    s.width = 'min(1360px, 92vw)';
    s.height = 'calc(100vh - 120px)';
    s.padding = '12px 0';
  }

  private applyPrimaryColumnStyle(): void {
    const s = this.primaryColumn.style;
    s.display = 'flex';
    s.flexDirection = 'column';
    s.alignItems = 'stretch';
    s.justifyContent = 'flex-start';
    // The ONE width the menu column has. It was 380px, which was narrower than the
    // list's own 460px clamp and narrower still than the item descriptions below:
    // the two-line "Choose game mode (Horde, Bomb Defusal, ...)" text wrapped to
    // three lines in a 356px content box. 440px is the number the descriptions were
    // already written against.
    s.flex = '0 0 440px';
  }

  private applyTitleStyle(): void {
    const s = this.titleEl.style;
    s.fontSize = '22px';
    s.fontWeight = '700';
    s.letterSpacing = '2px';
    s.color = '#ffffff';
    s.textTransform = 'uppercase';
    s.marginBottom = '12px';
    s.whiteSpace = 'nowrap';
  }

  private applySubtitleStyle(): void {
    const s = this.subtitleEl.style;
    s.fontSize = '13px';
    s.color = '#8ea5c8';
    s.marginBottom = '20px';
    s.display = 'none';
    s.maxWidth = '400px';
  }

  private applyListStyle(): void {
    const s = this.listEl.style;
    s.display = 'flex';
    s.flexDirection = 'column';
    s.gap = '6px';
    // Fill the column rather than clamping to its own width. The clamp was the
    // second writer of the same number the column already owns: on a wide screen
    // the list asked for 460px inside a 380px column, so the rows stretched to 380
    // and the 460px max silently did nothing. One width, one place.
    s.width = '100%';
    s.maxHeight = '72vh';
    s.overflowY = 'auto';
    s.border = '1px solid rgba(255, 255, 255, 0.1)';
    s.borderRadius = '14px';
    s.padding = '12px';
    s.backgroundColor = 'rgba(10, 18, 34, 0.95)';
  }

  private applyFooterStyle(): void {
    const s = this.footerEl.style;
    s.marginTop = '16px';
    s.fontSize = '12px';
    s.color = '#7387a2';
    s.display = 'none';
  }

  private applyAccessoryHostStyle(): void {
    const s = this.accessoryHost.style;
    s.display = 'none';
    s.flex = '1 1 0';
    s.minWidth = '480px';
    s.padding = '20px';
    s.borderRadius = '20px';
    s.background = 'rgba(8, 15, 30, 0.96)';
    s.border = '1px solid rgba(255, 255, 255, 0.1)';
    s.overflow = 'hidden';
    s.height = '100%';
  }

  /**
   * Bottom-centre host.
   *
   * `bottom: 7vh` rather than a pixel value, so it holds its distance from the
   * controls on a short window — a login form that overlaps the footer on a laptop
   * is worse than one that sits slightly high on a tall monitor.
   *
   * No background of its own: the panel brings its own. A second scrim here would
   * darken the vista in exactly the one place it is supposed to be visible.
   *
   * `pointerEvents: none` on the HOST with the panel re-enabling them on itself: an
   * invisible 920px-wide box across the bottom of the screen would otherwise eat
   * clicks aimed at the menu behind it, and it is `display: none` whenever empty, so
   * the risk only exists while something is mounted.
   */
  private applyBottomHostStyle(): void {
    const s = this.bottomHost.style;
    s.position = 'absolute';
    s.left = '50%';
    s.bottom = '7vh';
    s.transform = 'translateX(-50%)';
    s.display = 'none';
    s.alignItems = 'flex-end';
    s.gap = '14px';
    s.maxWidth = 'min(920px, 92vw)';
    s.pointerEvents = 'none';
  }


  /**
   * The updates panel, mounted in the right-hand accessory column beside the menu.
   *
   * It used to live at the bottom of the viewport with `position: fixed`, which
   * overlapped the menu column and covered the 3D scene. Stacked inside the
   * accessory column instead, it reads as a sidebar panel and stays out of the
   * camera's way.
   */
  private applyUpdatesBelowStyle(): void {
    const s = this.updatesBelow.style;
    s.display = 'none';
    s.flexDirection = 'column';
    s.gap = '8px';
    s.padding = '14px 18px';
    s.borderRadius = '20px';
    s.background = 'rgba(8, 15, 30, 0.96)';
    s.border = '1px solid rgba(255, 255, 255, 0.1)';
    s.overflow = 'hidden';
    s.height = '100%';
    s.width = '100%';
    s.boxSizing = 'border-box';
  }

  private applyVersionStyle(): void {
    const s = this.versionEl.style;
    s.position = 'absolute';
    s.bottom = '16px';
    s.right = '24px';
    s.fontSize = '11px';
    s.color = '#61748d';
    s.letterSpacing = '1px';
  }

  /**
   * Render the updates panel from a feed.
   *
   * Public because `MainMenuRenderer` owns the fetch too: the panel is rebuilt
   * in place when the live feed arrives, so nothing else in the menu has to
   * know the content is asynchronous.
   */
  renderNewsFeed(feed: NewsFeed): void {
    this._lastFeed = feed;
    this.updatesBelow.innerHTML = '';

    const header = document.createElement('div');
    header.style.display = 'flex';
    header.style.alignItems = 'baseline';
    header.style.justifyContent = 'space-between';
    header.style.gap = '10px';
    header.style.marginBottom = '4px';

    const title = document.createElement('div');
    title.textContent = feed.title;
    title.style.fontSize = '13px';
    title.style.fontWeight = '700';
    title.style.letterSpacing = '1px';
    title.style.textTransform = 'uppercase';
    title.style.color = '#ffffff';
    header.appendChild(title);

    if (feed.build !== undefined) {
      const build = document.createElement('div');
      build.textContent = feed.build;
      build.style.fontSize = '11px';
      build.style.fontWeight = '700';
      build.style.color = '#7fb2ff';
      header.appendChild(build);
    }
    this.updatesBelow.appendChild(header);

    if (feed.updatedAt !== undefined) {
      const stamp = document.createElement('div');
      stamp.textContent = t('news.updated', { date: feed.updatedAt });
      stamp.style.fontSize = '10px';
      stamp.style.color = '#7387a2';
      stamp.style.marginBottom = '12px';
      this.updatesBelow.appendChild(stamp);
    }

    if (feed.entries.length === 0) {
      // A cleared feed is a REAL answer, not a failure: `parseNewsFeed` accepts
      // an empty `entries` array, so this is the render half of that decision.
      // Falling back to the bundled notes here would show players updates the
      // operator deliberately removed.
      const empty = document.createElement('div');
      empty.textContent = t('news.empty');
      empty.style.fontSize = '11px';
      empty.style.color = '#8ea1be';
      this.updatesBelow.appendChild(empty);
      return;
    }

    // Every served entry, NOT a slice. The server already caps the feed at
    // `NEWS_MAX_ENTRIES`, and this panel scrolls — a second cap here, in the
    // view, would hide releases with no way to reach them.
    for (const entry of feed.entries) {
      this.updatesBelow.appendChild(this.buildNewsEntryElement(entry));
    }
  }

  /** One release entry: meta line, headline, bullets. */
  private buildNewsEntryElement(entry: NewsEntry): HTMLDivElement {
    const el = document.createElement('div');
    el.style.paddingBottom = '10px';
    el.style.marginBottom = '10px';
    // Every entry, including the last, carries a rule. It reads as a closing
    // border under the feed, and adding a "skip it on the last child" pass over
    // a live DOM would be a second render rule for one pixel.
    el.style.borderBottom = '1px solid rgba(255, 255, 255, 0.06)';

    const meta = document.createElement('div');
    meta.style.display = 'flex';
    meta.style.alignItems = 'center';
    meta.style.gap = '6px';
    meta.style.marginBottom = '3px';

    const when = document.createElement('span');
    when.textContent = `${entry.date} · ${entry.version}`;
    when.style.fontSize = '10px';
    when.style.color = '#7387a2';
    meta.appendChild(when);

    if (entry.tag !== undefined) {
      const chip = document.createElement('span');
      chip.textContent = entry.tag.toUpperCase();
      chip.style.fontSize = '9px';
      chip.style.fontWeight = '700';
      chip.style.letterSpacing = '1px';
      chip.style.padding = '1px 6px';
      chip.style.borderRadius = '6px';
      chip.style.color = NEWS_TAG_COLORS[entry.tag] ?? NEWS_TAG_FALLBACK_COLOR;
      chip.style.background = 'rgba(255, 255, 255, 0.06)';
      meta.appendChild(chip);
    }
    el.appendChild(meta);

    const headline = document.createElement('div');
    headline.textContent = entry.title;
    headline.style.fontSize = '12px';
    headline.style.fontWeight = '700';
    headline.style.color = '#e4edff';
    el.appendChild(headline);

    const list = document.createElement('ul');
    list.style.margin = '4px 0 0';
    list.style.paddingLeft = '16px';
    list.style.color = '#b0c5e6';
    list.style.fontSize = '11px';
    list.style.lineHeight = '1.35';
    for (const item of entry.items) {
      const li = document.createElement('li');
      li.textContent = item;
      li.style.marginBottom = '3px';
      list.appendChild(li);
    }
    el.appendChild(list);

    return el;
  }

  private applyRowStyle(el: HTMLDivElement, item: SubMenuItemDef): void {
    const s = el.style;
    s.display = 'flex';
    s.flexDirection = 'column';
    s.padding = '8px 12px';
    s.minHeight = item.header ? 'auto' : '36px';
    s.fontSize = item.header ? '10px' : '13px';
    s.cursor = item.header ? 'default' : 'pointer';
    s.borderRadius = item.header ? '8px' : '10px';
    s.borderLeft = item.header ? 'none' : '3px solid transparent';

    if (item.header) {
      s.color = '#7d91ab';
      s.fontWeight = '700';
      s.textTransform = 'uppercase';
      s.background = 'transparent';
      return;
    }

    if (item.selected) {
      s.color = '#ffffff';
      s.background = 'rgba(56, 120, 240, 0.35)';
      s.borderLeftColor = '#7fb2ff';
    } else {
      s.color = '#dbe7f5';
      s.background = 'rgba(255, 255, 255, 0.04)';
      s.borderLeftColor = 'transparent';
    }
  }
}