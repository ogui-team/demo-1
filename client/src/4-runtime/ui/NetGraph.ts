import type { MultiplayerDebugStats } from '../../3-network/network/MultiplayerClient';
import { OGUI, OGUI_SHADOW } from '@engine/2-systems/render/ui/OGUITheme';

export class NetGraph {
  private static readonly STORAGE_KEY = 'ps1-engine.netgraph.visible';
  private root: HTMLDivElement;
  private visible = false;
  private statsProvider: () => MultiplayerDebugStats;

  /**
   * The readouts, created once and reused.
   *
   * `render()` runs every frame while visible, and it used to build the whole
   * block as an HTML string and assign it to `innerHTML` — so the browser
   * re-parsed six lines of markup, discarded the previous nodes, and laid the
   * block out again, sixty times a second, for a diagnostic overlay. These are
   * six text nodes that only ever have their `textContent` written.
   */
  private readonly valueEls = new Map<string, HTMLElement>();

  constructor(statsProvider: () => MultiplayerDebugStats) {
    this.statsProvider = statsProvider;
    this.root = document.createElement('div');
    this.root.id = 'netgraph-overlay';
    Object.assign(this.root.style, {
      position: 'fixed',
      // Below the HUD's own top gutter, so it sits under the player list
      // instead of on top of it. Both are top-right; the netgraph is a
      // diagnostic, the roster is gameplay.
      top: '46px',
      right: '14px',
      zIndex: String(OGUI.zNetGraph),
      pointerEvents: 'none',
      display: 'none',
      minWidth: '180px',
      background: OGUI.bgBase,
      border: `1px solid ${OGUI.border}`,
      boxShadow: OGUI_SHADOW.panel,
      color: OGUI.textPri,
      padding: '8px 10px',
      fontFamily: OGUI.font,
      fontSize: '10px',
      lineHeight: '1.45',
      letterSpacing: '1px',
      // Readouts of values that tick every frame: without tabular figures the
      // whole block re-centres on every ping change, so the number appears to
      // move while you are trying to read it.
      fontVariantNumeric: 'tabular-nums',
    });
    document.body.appendChild(this.root);

    if (typeof window !== 'undefined' && window.localStorage != null && window.localStorage.getItem(NetGraph.STORAGE_KEY) === '1') {
      this.show();
    }
  }

  show(): void {
    this.visible = true;
    this.root.style.display = 'block';
    if (typeof window !== 'undefined' && window.localStorage != null) {
      window.localStorage.setItem(NetGraph.STORAGE_KEY, '1');
    }
    this.render();
  }

  hide(): void {
    this.visible = false;
    this.root.style.display = 'none';
    if (typeof window !== 'undefined' && window.localStorage != null) {
      window.localStorage.setItem(NetGraph.STORAGE_KEY, '0');
    }
  }

  toggle(): void {
    this.visible ? this.hide() : this.show();
  }

  isVisible(): boolean {
    return this.visible;
  }

  update(): void {
    if (!this.visible) return;
    this.render();
  }

  destroy(): void {
    this.root.remove();
  }

  private render(): void {
    const stats = this.statsProvider();

    if (this.valueEls.size === 0) {
      const title = document.createElement('div');
      Object.assign(title.style, {
        color: OGUI.textHead,
        fontWeight: 'bold',
        letterSpacing: '2px',
        marginBottom: '4px',
        textTransform: 'uppercase',
      });
      title.textContent = 'Netgraph';
      this.root.appendChild(title);

      for (const [key] of NETGRAPH_ROWS) {
        const row = document.createElement('div');
        const label = document.createElement('span');
        label.textContent = key;
        label.style.color = OGUI.textSec;
        const value = document.createElement('span');
        value.style.color = OGUI.textPri;
        row.appendChild(label);
        row.appendChild(document.createTextNode(' '));
        row.appendChild(value);
        this.root.appendChild(row);
        this.valueEls.set(key, value);
      }
    }

    for (const [key, read] of NETGRAPH_ROWS) {
      const el = this.valueEls.get(key);
      if (el) el.textContent = read(stats);
    }
  }
}

/**
 * The rows, in display order, with their readers.
 *
 * The label doubles as the key, which is what keeps the DOM build and the
 * value update from drifting apart — the block is only created once, and then
 * every row must be found by the same string that built it.
 */
const NETGRAPH_ROWS: ReadonlyArray<[string, (stats: MultiplayerDebugStats) => string]> = [
  ['ping',     (s) => `${s.pingMs} ms`],
  ['in',       (s) => `${s.packetsInPerSec} pkt/s`],
  ['out',      (s) => `${s.packetsOutPerSec} pkt/s`],
  ['lat sim',  (s) => String(s.latencySimulation)],
  ['interp',   (s) => `${Math.max(0, Math.round(s.interpolationDelayMs))} ms`],
];
