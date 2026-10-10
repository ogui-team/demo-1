/**
 * TabbedBottomPanel
 * 
 * Composite bottom panel with tabs for Inspector, Spawn Library, and Systems.
 * Provides a tabbed interface to switch between different monitoring/editing tools.
 */

export interface TabbedPanelTab {
  id: string;
  label: string;
  content: HTMLElement;
}

export class TabbedBottomPanel {
  private readonly root: HTMLDivElement;
  private readonly tabBar: HTMLDivElement;
  private readonly contentArea: HTMLDivElement;
  private tabs: Map<string, TabbedPanelTab> = new Map();
  private activeTabId: string | null = null;
  private readonly tabButtons: Map<string, HTMLButtonElement> = new Map();

  constructor(initialTabs: TabbedPanelTab[] = []) {
    this.root = document.createElement('div');
    this.root.style.cssText = [
      'height:100%',
      'display:flex',
      'flex-direction:column',
      'min-height:0',
      'background:var(--suite-bg-1)',
      'color:var(--suite-fg-0)',
    ].join(';');

    // Tab bar
    this.tabBar = document.createElement('div');
    this.tabBar.style.cssText = [
      'display:flex',
      'gap:2px',
      'background:var(--suite-bg-0)',
      'border-bottom:1px solid var(--suite-border)',
      'padding:4px 8px',
      'overflow-x:auto',
      'overflow-y:hidden',
      'flex:0 0 auto',
    ].join(';');

    // Content area
    this.contentArea = document.createElement('div');
    this.contentArea.style.cssText = [
      'flex:1 1 auto',
      'min-height:0',
      'overflow:auto',
      'display:flex',
      'flex-direction:column',
    ].join(';');

    this.root.append(this.tabBar, this.contentArea);

    // Add initial tabs
    for (const tab of initialTabs) {
      this.addTab(tab);
    }

    // Activate first tab if available
    if (this.tabs.size > 0) {
      this.selectTab([...this.tabs.keys()][0]);
    }
  }

  addTab(tab: TabbedPanelTab): void {
    if (this.tabs.has(tab.id)) {
      return;
    }

    this.tabs.set(tab.id, tab);

    // Create tab button
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = tab.label;
    button.style.cssText = [
      'flex:0 0 auto',
      'padding:6px 12px',
      'border:1px solid transparent',
      'background:var(--suite-bg-1)',
      'color:var(--suite-fg-1)',
      'font-size:11px',
      'text-transform:uppercase',
      'letter-spacing:0.05em',
      'cursor:pointer',
      'white-space:nowrap',
      'transition:all 100ms ease',
    ].join(';');

    button.addEventListener('click', () => this.selectTab(tab.id));
    this.tabButtons.set(tab.id, button);
    this.tabBar.appendChild(button);

    // Prepare tab content (hidden initially)
    tab.content.style.display = 'none';
    this.contentArea.appendChild(tab.content);
  }

  selectTab(tabId: string): void {
    if (!this.tabs.has(tabId)) {
      return;
    }

    // Hide previous tab
    if (this.activeTabId) {
      const prevTab = this.tabs.get(this.activeTabId);
      if (prevTab) {
        prevTab.content.style.display = 'none';
      }
      const prevButton = this.tabButtons.get(this.activeTabId);
      if (prevButton) {
        prevButton.style.cssText = [
          'flex:0 0 auto',
          'padding:6px 12px',
          'border:1px solid transparent',
          'background:var(--suite-bg-1)',
          'color:var(--suite-fg-1)',
          'font-size:11px',
          'text-transform:uppercase',
          'letter-spacing:0.05em',
          'cursor:pointer',
          'white-space:nowrap',
          'transition:all 100ms ease',
        ].join(';');
      }
    }

    // Show new tab
    this.activeTabId = tabId;
    const nextTab = this.tabs.get(tabId);
    if (nextTab) {
      nextTab.content.style.display = 'flex';
      nextTab.content.style.flexDirection = 'column';
      nextTab.content.style.flex = '1 1 auto';
      nextTab.content.style.minHeight = '0';
    }

    // Highlight button
    const nextButton = this.tabButtons.get(tabId);
    if (nextButton) {
      nextButton.style.cssText = [
        'flex:0 0 auto',
        'padding:6px 12px',
        'border:1px solid var(--suite-border)',
        'background:var(--suite-bg-2)',
        'color:var(--suite-fg-0)',
        'font-size:11px',
        'text-transform:uppercase',
        'letter-spacing:0.05em',
        'cursor:pointer',
        'white-space:nowrap',
        'transition:all 100ms ease',
      ].join(';');
    }
  }

  getElement(): HTMLElement {
    return this.root;
  }

  getActiveTabId(): string | null {
    return this.activeTabId;
  }

  destroy(): void {
    for (const tab of this.tabs.values()) {
      tab.content.remove();
    }
    this.tabBar.remove();
    this.contentArea.remove();
    this.root.remove();
  }
}
