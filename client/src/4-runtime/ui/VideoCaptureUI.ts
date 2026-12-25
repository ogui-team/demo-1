/**
 * VideoCaptureUI — the REC indicator shown over the canvas while recording.
 *
 * The indicator is a small red dot with a `REC: MM:SS` timer, fixed to the
 * top-left of the viewport with `pointer-events: none` so it cannot intercept
 * input or cover canvas controls. It owns exactly one DOM node, created lazily
 * on first `show()` and removed on `dispose()`.
 *
 * Timing is local and cosmetic only: it is never read by simulation code, so
 * wall-clock display timers are fine here.
 */

const INDICATOR_ID = 'video-capture-rec-indicator';
const DOT_ID = 'video-capture-rec-dot';
const LABEL_ID = 'video-capture-rec-label';
const STYLE_ID = 'video-capture-rec-style';

/** `00:00` default before anything has elapsed. */
function formatElapsed(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return String(minutes).padStart(2, '0') + ':' + String(rest).padStart(2, '0');
}

/** Inject the pulse keyframes once, scoped to this indicator. */
function installStyle(doc: Document): void {
  let style = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!style) {
    style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
#${INDICATOR_ID} {
  position: fixed;
  top: 12px;
  left: 12px;
  z-index: 9100;
  pointer-events: none;
  user-select: none;
}
#${DOT_ID} {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: #ff1a1a;
  box-shadow: 0 0 8px #ff1a1a;
  animation: ${INDICATOR_ID}-pulse 1.2s infinite ease-in-out;
}
@keyframes ${INDICATOR_ID}-pulse {
  0%, 100% { opacity: 1; box-shadow: 0 0 8px #ff1a1a; }
  50% { opacity: 0.6; box-shadow: 0 0 14px #ff4d4d; }
}
`;
    doc.head.appendChild(style);
  }
}

export interface VideoCaptureUIHandle {
  /** Show the indicator and start the timer. Safe to call while visible. */
  show(): void;
  /** Hide the indicator and stop the timer. */
  hide(): void;
  /** Remove the node and the injected stylesheet. Idempotent. */
  dispose(): void;
}

export class VideoCaptureUI implements VideoCaptureUIHandle {
  private readonly doc: Document;
  private root: HTMLDivElement | null = null;
  private dot: HTMLSpanElement | null = null;
  private label: HTMLSpanElement | null = null;
  private timerId: ReturnType<typeof setInterval> | null = null;
  private startedAt = 0;

  constructor(doc: Document = document) {
    this.doc = doc;
  }

  private ensureCreated(): void {
    if (this.root) return;
    installStyle(this.doc);

    this.root = this.doc.createElement('div');
    this.root.id = INDICATOR_ID;
    this.root.style.cssText =
      'display:none;' +
      'align-items:center;' +
      'gap:6px;' +
      'padding:4px 10px;' +
      'border-radius:4px;' +
      'background:rgba(0,0,0,0.6);' +
      'color:#fff;' +
      'font:600 13px/1 monospace;' +
      'pointer-events:none;' +
      'user-select:none;' +
      'transition:opacity 180ms ease;';

    this.dot = this.doc.createElement('span');
    this.dot.id = DOT_ID;
    this.root.appendChild(this.dot);

    this.label = this.doc.createElement('span');
    this.label.id = LABEL_ID;
    this.label.textContent = 'REC: 00:00';
    this.root.appendChild(this.label);

    this.doc.body.appendChild(this.root);
  }

  private updateLabel(): void {
    if (!this.label) return;
    this.label.textContent = 'REC: ' + formatElapsed((Date.now() - this.startedAt) / 1000);
  }

  show(): void {
    if (!this.root) this.ensureCreated();
    if (!this.root) return;
    this.root.style.display = 'flex';
    this.startedAt = Date.now();
    this.updateLabel();
    this.stopTimer();
    this.timerId = setInterval(() => {
      this.updateLabel();
    }, 250);
  }

  hide(): void {
    this.stopTimer();
    if (this.root) {
      this.root.style.display = 'none';
    }
  }

  dispose(): void {
    this.stopTimer();
    if (this.root) {
      try {
        this.root.remove();
      } catch {
        // Element already removed.
      }
      this.root = null;
      this.dot = null;
      this.label = null;
    }
    const style = this.doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
    if (style && style.isConnected) {
      try {
        style.remove();
      } catch {
        // ignore
      }
    }
  }

  private stopTimer(): void {
    if (this.timerId !== null) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
  }
}

/** A default, module-scoped indicator for callers that do not need their own instance. */
export const defaultVideoCaptureUI = new VideoCaptureUI();
