import { OGUI } from '../../../../../4-runtime/ui/OGUITheme';
import type { IDisposable } from '../lifecycle';

export interface RTSHUDCommand {
  id: string;
  label: string;
  hotkey: string;
  enabled: boolean;
}

export type RTSHUDCommandHandler = (commandId: string) => void;

export class RTSHUDSystem implements IDisposable {
  private root: HTMLDivElement | null = null;
  private statusEl: HTMLDivElement | null = null;
  private commandButtons: Map<string, HTMLButtonElement> = new Map();
  private commandHandler: RTSHUDCommandHandler | null = null;

  setCommandHandler(handler: RTSHUDCommandHandler | null): void {
    this.commandHandler = handler;
  }

  mount(): void {
    if (this.root) return;
    this.root = document.createElement('div');
    this.root.id = 'rts-hud-overlay';
    Object.assign(this.root.style, {
      position: 'absolute',
      bottom: '16px',
      right: '16px',
      display: 'grid',
      gridTemplateColumns: 'repeat(3, 64px)',
      gap: '8px',
      padding: '12px',
      background: OGUI.bgPanel,
      border: `1px solid ${OGUI.border}`,
      borderRadius: '12px',
      zIndex: String(OGUI.zHUD + 20),
      pointerEvents: 'auto',
    });

    this.statusEl = document.createElement('div');
    Object.assign(this.statusEl.style, {
      gridColumn: '1 / -1',
      fontSize: '11px',
      color: OGUI.textSec,
      letterSpacing: '0.3px',
      marginBottom: '4px',
    });
    this.statusEl.textContent = 'Gold: 0';
    this.root.appendChild(this.statusEl);
    document.body.appendChild(this.root);
  }

  setStatus(text: string): void {
    if (!this.statusEl) return;
    this.statusEl.textContent = text;
  }

  setCommands(commands: RTSHUDCommand[]): void {
    if (!this.root) return;
    this.root.innerHTML = '';
    this.commandButtons.clear();

    for (const command of commands) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = `${command.hotkey} ${command.label}`;
      button.disabled = !command.enabled;
      Object.assign(button.style, {
        minWidth: '64px',
        minHeight: '40px',
        color: OGUI.textPri,
        background: command.enabled ? OGUI.bgPanel : 'rgba(255,255,255,0.08)',
        border: `1px solid ${OGUI.border}`,
        borderRadius: '8px',
        cursor: command.enabled ? 'pointer' : 'not-allowed',
      });
      button.addEventListener('click', () => {
        if (!command.enabled) return;
        this.commandHandler?.(command.id);
      });
      this.commandButtons.set(command.id, button);
      this.root.appendChild(button);
    }
  }

  update(_dt: number): void {
    // HUD logic is event-driven; live updates can be handled by the game mode.
  }

  dispose(): void {
    this.commandButtons.clear();
    this.statusEl = null;
    if (this.root) {
      this.root.remove();
      this.root = null;
    }
  }
}
