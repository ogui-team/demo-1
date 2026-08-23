/**
 * MainMenuRenderer
 *
 * DOM overlay that renders a CS 1.6-styled text menu.
 * No game logic lives here — it receives a SubMenuDef and paints rows.
 *
 * Uses event delegation on the list container so that DOM rebuilds
 * during hover don't break click events.
 */

// ─── Types ────────────────────────────────────────────────────────────

export interface SubMenuItemDef {
  label: string;
  selected: boolean;
  header?: boolean;
  toggleState?: boolean;
  /** Optional secondary description line. */
  description?: string;
}

export interface SubMenuDef {
  title: string;
  items: SubMenuItemDef[];
  /** Small text below the title (e.g. "← ESC to go back"). */
  subtitle?: string;
}

// ─── MainMenuRenderer ─────────────────────────────────────────────────
import { OGUI, injectOGUIStylesheet } from './OGUITheme';
export class MainMenuRenderer {
  private root: HTMLDivElement;
  private contentRow: HTMLDivElement;
  private primaryColumn: HTMLDivElement;
  private headerBar: HTMLDivElement;
  private titleEl: HTMLDivElement;
  private subtitleEl: HTMLDivElement;
  private listEl: HTMLDivElement;
  private versionEl: HTMLDivElement;
  private footerEl: HTMLDivElement;
  private accessoryHost: HTMLDivElement;
  private updatesPanel: HTMLDivElement;

  /* Callback wiring set by MainMenu */
  onHover: ((index: number) => void) | null = null;
  onClick: ((index: number) => void) | null = null;

  /** Cached items for in-place selection updates. */
  private _currentItems: SubMenuItemDef[] = [];

  constructor() {
    injectOGUIStylesheet();
    const styleSheet = document.createElement('style');
    styleSheet.textContent = `
      @keyframes nexusCubeSpin {
        from { transform: rotateX(24deg) rotateY(-28deg) rotateZ(0deg); }
        to { transform: rotateX(24deg) rotateY(-28deg) rotateZ(360deg); }
      }
    `;
    document.head?.appendChild(styleSheet);
    this.root = document.createElement('div');
    this.root.id = 'cs-main-menu';
    this.applyRootStyle();

    this.headerBar = document.createElement('div');
    this.applyHeaderBarStyle();
    this.root.appendChild(this.headerBar);

    this.titleEl = document.createElement('div');
    this.applyTitleStyle();
    this.headerBar.appendChild(this.titleEl);

    this.subtitleEl = document.createElement('div');
    this.applySubtitleStyle();
    this.headerBar.appendChild(this.subtitleEl);

    this.contentRow = document.createElement('div');
    this.applyContentRowStyle();
    this.root.appendChild(this.contentRow);

    this.primaryColumn = document.createElement('div');
    this.applyPrimaryColumnStyle();
    this.contentRow.appendChild(this.primaryColumn);

    // item list
    this.listEl = document.createElement('div');
    this.applyListStyle();
    this.primaryColumn.appendChild(this.listEl);

    // footer hint
    this.footerEl = document.createElement('div');
    this.applyFooterStyle();
    this.primaryColumn.appendChild(this.footerEl);

    this.accessoryHost = document.createElement('div');
    this.applyAccessoryHostStyle();
    this.contentRow.appendChild(this.accessoryHost);

    this.updatesPanel = document.createElement('div');
    this.applyUpdatesPanelStyle();

    // bottom version string
    this.versionEl = document.createElement('div');
    this.applyVersionStyle();
    this.versionEl.textContent = 'NEXUS ENGINE v0.3.11 | Transactional DOD Kernel';
    this.root.appendChild(this.versionEl);

    this.setUpdateNotes([
      'Core bootstrap now instantiates the editor menu early so spawn libraries can register correctly.',
      'Editor spawn library wiring now propagates into the runtime UI more reliably.',
      'Main menu now surfaces update information and change summaries at startup.',
      'Map and prefab library state is now clearer in the editor experience.',
    ], [
      'Add direct GitHub change log visibility in the menu by next patch.',
      'Expose a dedicated map/spawn browser panel inside editor mode.',
      'Improve save/load workflow and map metadata display.',
      'Add an in-menu “release notes” history panel for future releases.',
    ]);

    // ── Event delegation on list container ─────────────────────────
    this.listEl.addEventListener('mouseover', (e: MouseEvent) => {
      const row = (e.target as HTMLElement).closest('[data-menu-index]') as HTMLElement | null;
      if (row) {
        const idx = parseInt(row.dataset.menuIndex!, 10);
        if (!isNaN(idx)) this.onHover?.(idx);
      }
    });

    // Use mousedown — click doesn't fire if hover re-renders between
    // mousedown and mouseup (the target element gets replaced).
    this.listEl.addEventListener('mousedown', (e: MouseEvent) => {
      e.preventDefault(); // prevent focus / text-selection side-effects
      const row = (e.target as HTMLElement).closest('[data-menu-index]') as HTMLElement | null;
      if (row) {
        const idx = parseInt(row.dataset.menuIndex!, 10);
        if (!isNaN(idx)) this.onClick?.(idx);
      }
    });

    this.setUpdateNotes([
      'New Settings menu with easier controls for touch, graphics, and audio.',
      'Settings now save automatically and return after restart.',
      'Crispy shader and graphics options are now accessible from the menu.',
      'Simplified root menu for casual users and beginners.',
    ], [
      'More GitHub release info will appear directly in next menu patch.',
      'Spawn library and map metadata panel improvements are planned soon.',
      'Save/load UX updates to make map management easier.',
      'Improved editor onboarding and change log access coming soon.',
    ]);

    document.body.appendChild(this.root);
    this.hide();
  }

  // ─── Public API ──────────────────────────────────────────────────────

  render(def: SubMenuDef): void {
    this._currentItems = def.items;
    this.titleEl.textContent = def.title;
    this.subtitleEl.textContent = def.subtitle ?? '';
    this.subtitleEl.style.display = def.subtitle ? 'block' : 'none';
    this.listEl.innerHTML = '';

    def.items.forEach((item, i) => {
      const row = document.createElement('div');
      this.applyRowStyle(row, item);

      // Rows that are not headers get a data attribute for delegation
      if (!item.header) {
        row.dataset.menuIndex = String(i);
      }

      // Toggle indicator
      if (item.toggleState !== undefined) {
        const labelSpan = document.createElement('span');
        labelSpan.textContent = item.label;
        row.appendChild(labelSpan);

        const badge = document.createElement('span');
        badge.textContent = item.toggleState ? ' [ON]' : ' [OFF]';
      badge.style.color = item.toggleState ? OGUI.toggleOn : OGUI.toggleOff;
        badge.style.marginLeft = '8px';
        badge.style.fontWeight = 'bold';
        row.appendChild(badge);
      } else {
        row.textContent = item.label;
      }

      // Optional description
      if (item.description) {
        const desc = document.createElement('div');
        desc.textContent = item.description;
        desc.style.fontSize = '11px';
        desc.style.color = OGUI.textDim;
        desc.style.marginTop = '2px';
        desc.style.lineHeight = '1.3';
        row.appendChild(desc);
      }

      this.listEl.appendChild(row);
    });
  }

  /**
   * Update only the visual selection state without rebuilding the DOM.
   * This is used by hover so that click targets remain stable.
   */
  updateSelection(selectedIndex: number): void {
    const rows = this.listEl.children;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i] as HTMLDivElement;
      const item = this._currentItems[i];
      if (!item || item.header) continue;
      const isSelected = i === selectedIndex;
      row.style.color = isSelected ? OGUI.textWhite : OGUI.textSec;
      row.style.background = isSelected ? OGUI.bgSelected : 'transparent';
      row.style.borderLeftColor = isSelected ? OGUI.borderSel : 'transparent';
    }
  }

  setFooter(text: string): void {
    this.footerEl.textContent = text;
    this.footerEl.style.display = text ? 'block' : 'none';
  }

  setUpdateNotes(latest: string[], upcoming: string[]): void {
    this.renderUpdateNotes(latest, upcoming);
  }

  setUpdatesPanelVisible(visible: boolean): void {
    this.updatesPanel.style.display = visible ? 'grid' : 'none';
    if (visible) {
      if (this.updatesPanel.parentElement !== this.accessoryHost) {
        this.accessoryHost.appendChild(this.updatesPanel);
      }
      this.accessoryHost.style.display = 'block';
    } else {
      if (this.updatesPanel.parentElement === this.accessoryHost) {
        this.accessoryHost.removeChild(this.updatesPanel);
      }
      if (this.accessoryHost.childElementCount === 0) {
        this.accessoryHost.style.display = 'none';
      }
    }
  }

  setAccessoryPanel(element: HTMLElement | null): void {
    this.accessoryHost.innerHTML = '';
    if (!element) {
      this.accessoryHost.style.display = 'none';
      return;
    }
    this.accessoryHost.style.display = 'block';
    this.accessoryHost.appendChild(element);
  }

  show(): void {
    this.root.style.display = 'flex';
  }

  hide(): void {
    this.root.style.display = 'none';
  }

  destroy(): void {
    this.root.remove();
  }

  // ─── Styling ─────────────────────────────────────────────────────────

  private applyRootStyle(): void {
    const s = this.root.style;
    s.position = 'fixed';
    s.top = '0';
    s.left = '0';
    s.width = '100vw';
    s.height = '100vh';
    s.display = 'flex';
    s.flexDirection = 'column';
    s.alignItems = 'center';
    s.justifyContent = 'flex-start';
    s.padding = '40px 0 40px 0';
    s.zIndex = String(OGUI.zMenu);
    s.fontFamily = "'Inter', system-ui, sans-serif";
    s.userSelect = 'none';
    s.backgroundColor = 'transparent';
    s.backgroundImage = 'none';
    s.backdropFilter = 'none';
    s.color = OGUI.textPri;
    s.overflow = 'hidden';
  }

  private applyHeaderBarStyle(): void {
    const s = this.headerBar.style;
    s.display = 'flex';
    s.flexDirection = 'column';
    s.alignItems = 'center';
    s.justifyContent = 'center';
    s.width = '100%';
    s.maxWidth = '920px';
    s.marginBottom = '20px';
    s.padding = '0 16px';
    s.textAlign = 'center';
  }

  private applyContentRowStyle(): void {
    const s = this.contentRow.style;
    s.position = 'relative';
    s.zIndex = '1';
    s.display = 'flex';
    s.alignItems = 'flex-start';
    s.justifyContent = 'space-between';
    s.gap = '24px';
    s.width = '100%';
    s.maxWidth = '1180px';
    s.height = 'calc(100vh - 180px)';
    s.padding = '0 40px';
    s.minHeight = '0';
    s.margin = '0 auto';
  }

  private applyPrimaryColumnStyle(): void {
    const s = this.primaryColumn.style;
    s.display = 'flex';
    s.flexDirection = 'column';
    s.alignItems = 'stretch';
    s.justifyContent = 'flex-start';
    s.flex = '0 0 300px';
    s.maxWidth = '300px';
  }

  private applyTitleStyle(): void {
    const s = this.titleEl.style;
    s.fontSize = '26px';
    s.fontWeight = '900';
    s.letterSpacing = '2.4px';
    s.color = '#f8fbff';
    s.textTransform = 'uppercase';
    s.marginBottom = '10px';
    s.textShadow = '0 20px 90px rgba(64, 149, 255, 0.20)';
    s.fontFamily = "'Inter', system-ui, sans-serif";
    s.whiteSpace = 'nowrap';
    s.width = '100%';
  }

  private applySubtitleStyle(): void {
    const s = this.subtitleEl.style;
    s.fontSize = '14px';
    s.color = '#aec5e4';
    s.marginBottom = '24px';
    s.lineHeight = '1.5';
    s.letterSpacing = '0.3px';
    s.display = 'none';
    s.maxWidth = '420px';
    s.alignSelf = 'center';
    s.textAlign = 'center';
  }

  private applyListStyle(): void {
    const s = this.listEl.style;
    s.display = 'flex';
    s.flexDirection = 'column';
    s.gap = '6px';
    s.minWidth = '280px';
    s.maxWidth = '300px';
    s.width = 'min(300px, 36vw)';
    s.maxHeight = '70vh';
    s.overflowY = 'auto';
    s.border = '1px solid rgba(255, 255, 255, 0.08)';
    s.borderRadius = '18px';
    s.padding = '14px';
    s.backgroundColor = 'rgba(7, 12, 22, 0.88)';
    s.boxShadow = '0 28px 110px rgba(3, 8, 18, 0.3)';
    s.backdropFilter = 'blur(16px)';
  }

  private applyFooterStyle(): void {
    const s = this.footerEl.style;
    s.marginTop = '18px';
    s.fontSize = '12px';
    s.color = '#7f95b1';
    s.letterSpacing = '0.3px';
    s.display = 'none';
  }

  private applyAccessoryHostStyle(): void {
    const s = this.accessoryHost.style;
    s.display = 'none';
    s.flex = '0 0 360px';
    s.minWidth = '320px';
    s.maxWidth = '360px';
    s.alignSelf = 'stretch';
    s.padding = '18px';
    s.borderRadius = '24px';
    s.background = 'rgba(9, 16, 30, 0.92)';
    s.border = '1px solid rgba(255,255,255,0.06)';
    s.boxShadow = '0 28px 84px rgba(3,8,18,0.32)';
    s.overflow = 'hidden';
    s.height = '100%';
    s.minHeight = '0';
  }


  private applyUpdatesPanelStyle(): void {
    const s = this.updatesPanel.style;
    s.display = 'none';
    s.gap = '10px';
    s.width = 'min(320px, 28vw)';
    s.padding = '18px';
    s.marginTop = '14px';
    s.background = 'rgba(10, 18, 32, 0.88)';
    s.border = '1px solid rgba(255,255,255,0.08)';
    s.borderRadius = '20px';
    s.boxShadow = '0 24px 64px rgba(0, 0, 0, 0.18)';
    s.color = '#d6e2ff';
  }

  private applyVersionStyle(): void {
    const s = this.versionEl.style;
    s.position = 'absolute';
    s.bottom = '18px';
    s.right = '24px';
    s.fontSize = '12px';
    s.color = '#7d95b2';
    s.letterSpacing = '1px';
    s.fontFamily = "'Inter', system-ui, sans-serif";
  }

  private renderUpdateNotes(latest: string[] = [], upcoming: string[] = []): void {
    this.updatesPanel.innerHTML = '';

    const createSection = (titleText: string, subtitleText: string, entries: string[]) => {
      const safeEntries = entries ?? [];
      const section = document.createElement('div');
      section.style.display = 'flex';
      section.style.flexDirection = 'column';
      section.style.gap = '8px';

      const title = document.createElement('div');
      title.textContent = titleText;
      title.style.fontSize = '13px';
      title.style.fontWeight = '700';
      title.style.color = '#f5fbff';
      section.appendChild(title);

      const description = document.createElement('div');
      description.textContent = subtitleText;
      description.style.fontSize = '12px';
      description.style.color = '#a2b4d2';
      description.style.lineHeight = '1.5';
      section.appendChild(description);

      const list = document.createElement('ul');
      list.style.margin = '6px 0 0';
      list.style.paddingLeft = '18px';
      list.style.color = '#d2e2ff';
      list.style.fontSize = '12px';
      list.style.lineHeight = '1.55';
      safeEntries.forEach((note) => {
        const item = document.createElement('li');
        item.textContent = note;
        item.style.marginBottom = '6px';
        list.appendChild(item);
      });
      section.appendChild(list);
      return section;
    };

    this.updatesPanel.appendChild(createSection('Latest Updates', 'Current engine changes from GitHub:', latest));
    this.updatesPanel.appendChild(createSection('Upcoming Updates', 'Planned improvements and next steps:', upcoming));
  }

  private applyRowStyle(el: HTMLDivElement, item: SubMenuItemDef): void {
    const s = el.style;
    s.display = 'flex';
    s.flexDirection = 'column';
    s.padding = '8px 12px';
    s.minHeight = item.header ? 'auto' : '38px';
    s.fontSize = item.header ? '10px' : '13px';
    s.letterSpacing = item.header ? '1px' : '0.3px';
    s.cursor = item.header ? 'default' : 'pointer';
    s.transition = 'background 0.18s ease, color 0.18s ease, transform 0.18s ease, box-shadow 0.18s ease';
    s.borderRadius = item.header ? '10px' : '16px';
    s.borderLeft = item.header ? 'none' : '3px solid transparent';
    s.fontFamily = "'Inter', system-ui, sans-serif";

    if (item.header) {
      s.color = '#8c9eb6';
      s.fontWeight = '700';
      s.textTransform = 'uppercase';
      s.opacity = '0.76';
      s.background = 'transparent';
      s.boxShadow = 'none';
      return;
    }

    if (item.selected) {
      s.color = '#ffffff';
      s.background = 'rgba(92, 150, 255, 0.22)';
      s.borderLeftColor = '#7fb2ff';
      s.boxShadow = 'inset 0 0 0 1px rgba(255, 255, 255, 0.08), 0 24px 60px rgba(20, 40, 80, 0.24)';
      s.transform = 'translateX(0)';
    } else {
      s.color = '#dbe7f5';
      s.background = 'rgba(255, 255, 255, 0.06)';
      s.borderLeftColor = 'transparent';
      s.boxShadow = '0 0 0 1px rgba(255, 255, 255, 0.02)';
    }
  }
}
