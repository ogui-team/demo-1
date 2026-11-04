/**
 * WaypointUI — the Diablo-2-style teleport panel.
 *
 * THE INTERACTION
 * ----------------
 * Walk up to a discovered waypoint, press E, and a panel opens
 * listing all OTHER discovered waypoints. Click one to teleport.
 *
 * WHAT THE PANEL IS NOT
 * -----------------------
 * An authority. It reads the discovered waypoints through a port
 * and mutates nothing itself: the teleport action is a callback
 * the host owns, because the host owns the position write and,
 * in multiplayer, the server endpoint that has to authorise it.
 */

import {
  FRONTIER_WAYPOINTS,
  type FrontierWaypoint,
} from '@shared/contracts';
// Flight paths — 'Fly to...' fast-travel routes between regions.
import { type FlightPath, getAvailableFlights } from '@shared/contracts';
import { OGUI, OGUI_RADIUS } from '@engine/2-systems/render/ui/OGUITheme';
import { isActionBindingActive } from '@engine/0-foundation/foundation/KeybindingStore';

export interface WaypointConfig {
  /** The waypoint the player is currently standing at (getter for live value). */
  currentWaypoint: () => FrontierWaypoint | null;
  /** All discovered waypoints (including current). */
  discoveredWaypoints(): readonly FrontierWaypoint[];
  /**
   * Teleport to the target waypoint.
   * Returns the target waypoint on success, null on refusal.
   */
  onTeleport(target: FrontierWaypoint): FrontierWaypoint | null;
  /** Closes without acting. */
  onClose(): void;
  /** All active flight paths departing from the current region. */
  getAvailableFlights?(): readonly FlightPath[];
  /** Fly to the target flight path's destination. Returns true on success. */
  onFlyTo?(pathId: string): boolean;
}

const PANEL_WIDTH = 340;
const LIST_MAX_HEIGHT = 220;

/**
 * The panel. Keyboard-first like `FrontierLootPanel`:
 * Escape closes, Enter fires the selected teleport.
 */
export class WaypointUI {
  private readonly config: WaypointConfig;
  private backdrop: HTMLDivElement | null = null;
  private keyHandler: ((event: KeyboardEvent) => void) | null = null;
  private selectedIndex = 0;
  private open_ = false;
  private tab: 'teleport' | 'fly' = 'teleport';

  constructor(config: WaypointConfig) {
    this.config = config;
  }

  isOpen(): boolean {
    return this.open_;
  }

  open(): void {
    this.close();
    this.open_ = true;
    this.selectedIndex = 0;
    this.tab = 'teleport';

    const backdrop = document.createElement('div');
    Object.assign(backdrop.style, {
      position: 'fixed',
      inset: '0',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      background: 'transparent',
      pointerEvents: 'none',
      zIndex: String(OGUI.zHUD + 20),
    });
    backdrop.addEventListener('mousedown', (event: MouseEvent) => {
      if (event.target === backdrop) {
        event.preventDefault();
        this.close();
        this.config.onClose();
      }
    });
    this.backdrop = backdrop;

    const panel = document.createElement('div');
    Object.assign(panel.style, {
      width: `${PANEL_WIDTH}px`,
      boxSizing: 'border-box',
      padding: '14px 16px',
      fontFamily: OGUI.font,
      background: OGUI.bgPanel,
      border: `1px solid ${OGUI.borderSel}`,
      boxShadow: '0 10px 34px rgba(0, 0, 0, 0.6)',
      color: OGUI.textPri,
      userSelect: 'none',
      pointerEvents: 'auto',
    });
    backdrop.appendChild(panel);
    document.body.appendChild(backdrop);

    this.render(panel);

    this.keyHandler = (event: KeyboardEvent) => {
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === 'escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        this.close();
        this.config.onClose();
      } else if (key === 'tab' || key === 'arrowleft' || key === 'arrowright') {
        event.preventDefault();
        event.stopImmediatePropagation();
        this.toggleTab();
      } else if (isActionBindingActive(event, 'interact') || event.key === 'Enter') {
        event.preventDefault();
        event.stopImmediatePropagation();
        this.fireSelected();
      } else if (key === 'arrowup') {
        event.preventDefault();
        event.stopImmediatePropagation();
        this.moveSelection(-1);
      } else if (key === 'arrowdown') {
        event.preventDefault();
        event.stopImmediatePropagation();
        this.moveSelection(1);
      }
    };
    window.addEventListener('keydown', this.keyHandler, true);
  }

  private toggleTab(): void {
    if (!this.config.getAvailableFlights) return;
    this.tab = this.tab === 'teleport' ? 'fly' : 'teleport';
    this.selectedIndex = 0;
    if (this.backdrop) {
      const panel = this.backdrop.firstElementChild as HTMLDivElement | null;
      if (panel) this.render(panel);
    }
  }

  close(): void {
    if (this.keyHandler) {
      window.removeEventListener('keydown', this.keyHandler, true);
      this.keyHandler = null;
    }
    this.backdrop?.remove();
    this.backdrop = null;
    this.open_ = false;
  }

  dispose(): void {
    this.close();
  }

  private moveSelection(delta: number): void {
    const options = this.getSelectedOptions();
    if (options.length === 0) return;
    this.selectedIndex = (this.selectedIndex + delta + options.length) % options.length;
    this.refresh();
  }

  private fireSelected(): void {
    const options = this.getSelectedOptions();
    const target = options[this.selectedIndex];
    if (!target) return;
    if (this.tab === 'fly') {
      const flight = target as FlightPath;
      const result = this.config.onFlyTo?.(flight.id);
      if (result) {
        this.close();
      }
      return;
    }
    const result = this.config.onTeleport(target as FrontierWaypoint);
    if (result) {
      this.close();
    }
  }

  private getSelectedOptions(): readonly (FrontierWaypoint | FlightPath)[] {
    return this.tab === 'teleport' ? this.getTeleportOptions() : this.getFlyOptions();
  }

  private getTeleportOptions(): readonly FrontierWaypoint[] {
    const discovered = this.config.discoveredWaypoints();
    const current = this.config.currentWaypoint();
    if (!current) return discovered;
    // Exclude the current waypoint.
    return discovered.filter((wp) => wp.id !== current.id);
  }

  private getFlyOptions(): readonly FlightPath[] {
    const flights = this.config.getAvailableFlights?.() ?? [];
    const current = this.config.currentWaypoint();
    if (!current) return flights;
    // Show flights departing from the current region
    return flights.filter((f) => f.from === current.id);
  }

  private render(panel: HTMLDivElement): void {
    panel.textContent = '';

    const current = this.config.currentWaypoint();
    const headerRow = document.createElement('div');
    Object.assign(headerRow.style, {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: '8px',
    });
    const header = document.createElement('div');
    Object.assign(header.style, {
      fontSize: '11px',
      letterSpacing: '2px',
      color: OGUI.textHead,
      textTransform: 'uppercase',
    });
    header.textContent = current?.name ?? 'WAYPOINT';
    headerRow.appendChild(header);

    // X close button
    const closeBtn = document.createElement('button');
    Object.assign(closeBtn.style, {
      width: '24px',
      height: '24px',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      background: 'transparent',
      border: 'none',
      color: OGUI.textDim,
      fontSize: '16px',
      lineHeight: '1',
      cursor: 'pointer',
      padding: '0',
      borderRadius: `${OGUI_RADIUS.sm}px`,
      transition: 'background 0.1s, color 0.1s',
    });
    closeBtn.textContent = '✕';
    closeBtn.title = 'Close (Esc)';
    closeBtn.addEventListener('mouseenter', () => {
      closeBtn.style.background = 'rgba(255,255,255,0.1)';
      closeBtn.style.color = OGUI.textPri;
    });
    closeBtn.addEventListener('mouseleave', () => {
      closeBtn.style.background = 'transparent';
      closeBtn.style.color = OGUI.textDim;
    });
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.close();
      this.config.onClose();
    });
    headerRow.appendChild(closeBtn);

    panel.appendChild(headerRow);

    // Tab selector (only when flight paths are available)
    if (this.config.getAvailableFlights) {
      const tabRow = document.createElement('div');
      Object.assign(tabRow.style, {
        display: 'flex',
        gap: '6px',
        marginBottom: '10px',
      });
      const teleportTab = document.createElement('button');
      Object.assign(teleportTab.style, {
        flex: '1',
        padding: '6px 8px',
        fontSize: '11px',
        fontFamily: OGUI.font,
        background: this.tab === 'teleport' ? OGUI.borderSel : 'transparent',
        border: `1px solid ${this.tab === 'teleport' ? OGUI.textPri : OGUI.border}`,
        color: this.tab === 'teleport' ? OGUI.bgPanel : OGUI.textPri,
        cursor: 'pointer',
        borderRadius: `${OGUI_RADIUS.sm}px`,
      });
      teleportTab.textContent = 'Teleport';
      teleportTab.addEventListener('click', () => {
        if (this.tab !== 'teleport') {
          this.tab = 'teleport';
          this.selectedIndex = 0;
          this.render(panel);
        }
      });
      tabRow.appendChild(teleportTab);

      const flyTab = document.createElement('button');
      Object.assign(flyTab.style, {
        flex: '1',
        padding: '6px 8px',
        fontSize: '11px',
        fontFamily: OGUI.font,
        background: this.tab === 'fly' ? OGUI.borderSel : 'transparent',
        border: `1px solid ${this.tab === 'fly' ? OGUI.textPri : OGUI.border}`,
        color: this.tab === 'fly' ? OGUI.bgPanel : OGUI.textPri,
        cursor: 'pointer',
        borderRadius: `${OGUI_RADIUS.sm}px`,
      });
      flyTab.textContent = 'Fly to...';
      flyTab.addEventListener('click', () => {
        if (this.tab !== 'fly') {
          this.tab = 'fly';
          this.selectedIndex = 0;
          this.render(panel);
        }
      });
      tabRow.appendChild(flyTab);

      panel.appendChild(tabRow);
    }

    const subtitle = document.createElement('div');
    Object.assign(subtitle.style, {
      fontSize: '10px',
      color: OGUI.textDim,
      marginBottom: '10px',
    });
    subtitle.textContent =
      this.tab === 'teleport'
        ? 'Select a destination:'
        : 'Select a flight:';
    panel.appendChild(subtitle);

    const options = this.getSelectedOptions();

    if (options.length === 0) {
      const empty = document.createElement('div');
      Object.assign(empty.style, {
        fontSize: '11px',
        color: OGUI.textDim,
        padding: '16px',
        textAlign: 'center',
      });
      empty.textContent =
        this.tab === 'teleport'
          ? 'No other waypoints discovered yet.\nWalk to a new obelisk and attune to it.'
          : 'No flights available from here.';
      panel.appendChild(empty);
    } else {
      const list = document.createElement('div');
      Object.assign(list.style, {
        maxHeight: `${LIST_MAX_HEIGHT}px`,
        overflowY: 'auto',
        border: `1px solid ${OGUI.border}`,
        borderRadius: `${OGUI_RADIUS.sm}px`,
      });

      for (let i = 0; i < options.length; i += 1) {
        const option = options[i];
        const isSelected = i === this.selectedIndex;
        list.appendChild(this.optionElement(option, isSelected));
      }
      panel.appendChild(list);
    }

    const hint = document.createElement('div');
    Object.assign(hint.style, {
      marginTop: '10px',
      paddingTop: '8px',
      borderTop: `1px solid ${OGUI.border}`,
      fontSize: '10px',
      letterSpacing: '1px',
      color: OGUI.textDim,
    });
    hint.textContent =
      this.tab === 'teleport'
        ? '[ ↑/↓ ] SELECT      [ ENTER ] TELEPORT      [ ESC ] CLOSE'
        : '[ ↑/↓ ] SELECT      [ ENTER ] FLY TO      [ TAB ] SWITCH      [ ESC ] CLOSE';
    panel.appendChild(hint);
  }

  private optionElement(option: FrontierWaypoint | FlightPath, selected: boolean): HTMLDivElement {
    const line = document.createElement('div');
    Object.assign(line.style, {
      display: 'flex',
      alignItems: 'center',
      gap: '10px',
      padding: '8px 10px',
      fontSize: '12px',
      lineHeight: '1.5',
      color: selected ? OGUI.textPri : OGUI.textSec,
      background: selected ? 'rgba(255,255,255,0.06)' : 'transparent',
      cursor: 'pointer',
      borderRadius: `${OGUI_RADIUS.sm}px`,
    });

    // Glowing indicator
    const indicator = document.createElement('div');
    Object.assign(indicator.style, {
      width: '10px',
      height: '10px',
      borderRadius: '50%',
      background: this.tab === 'fly' ? '#ffaa00' : '#00ffff',
      boxShadow: this.tab === 'fly'
        ? '0 0 8px #ffaa00, 0 0 16px #ffaa00'
        : '0 0 8px #00ffff, 0 0 16px #00ffff',
      flexShrink: '0',
    });
    line.appendChild(indicator);

    const name = document.createElement('span');
    if (this.tab === 'fly') {
      const flight = option as FlightPath;
      name.textContent = `${flight.to}  ·  ${flight.travelTimeSec}s  ·  ${flight.cost}g`;
    } else {
      name.textContent = (option as FrontierWaypoint).name;
    }
    line.appendChild(name);

    line.addEventListener('click', () => {
      const opts = this.getSelectedOptions();
      this.selectedIndex = opts.indexOf(option as FrontierWaypoint | FlightPath);
      this.fireSelected();
    });

    return line;
  }

  private refresh(): void {
    if (this.backdrop) {
      const panel = this.backdrop.firstElementChild as HTMLDivElement | null;
      if (panel) this.render(panel);
    }
  }
}
